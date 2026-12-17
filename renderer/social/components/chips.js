// components/chips.js — THE CHIP SET. SIX VARIANTS, ONE API.
//
// Unit U-12 (overnight renderer port, W0-B). Contract: the cross-mockup census
// at `a5dec7876cae1a80e.md` §5(iii), re-read against the artifacts themselves:
//   TODAY-REFINED.html:1013-1025  `.cchip` / `.cchip.off` / `.cchip .lgs`
//   TODAY-REFINED.html:7423-7440  the cfg sheet's chip emitter (multi + All)
//   TODAY-REFINED.html:7565-7610  `cfgSet` — the min/max/All selection algebra
//   TODAY-REFINED.html:149-153    `.vchip` (variant switcher)
//   TODAY-REFINED.html:424-426    `#dock .dcat` (tray categories)
//   TODAY-REFINED.html:1084-1090  `.wmore` — THE OVERFLOW AFFORDANCE
//   TODAY-REFINED.html:4579-4589  `moreLink` / `morePop`
//   EXPLORE-REFINED.html:64-75    `.qchip` / `.car` / `.copt` / `.cnote` / `.dis`
//   EXPLORE-REFINED.html:279-292  `.wchip`, `.pchip`, `.tailchip`, `.winchip`
//   EXPLORE-REFINED.html:315-318  `.dchip.up/.dn/.fl`
//   EXPLORE-REFINED.html:1468     `wchip(label, tipText)`
//   CONNECTIONS-REFINED.html:233-239  `.chip` + `.zero` / `.miss` / `.dedup`
//   CONNECTIONS-REFINED.html:356-361  `.nchip` + `.pipd.up` / `.pipd.off`
//   CONNECTIONS-REFINED.html:1098-1111 `chips(c)` — the fact-chip emitter
//   SETTINGS-REFINED.html:197-202 `.chip` + `.pend`/`.rec`/`.adm`/`.plan`/`.bad`
//   CONTENT-REFINED.html:111-114  `.lanechip` + `.pip`
//   MUSIC-CATALOG-REFINED.html:175-210 `.cmchip`, `.lanechip`, `.stchip`
//
// WHY THIS FILE EXISTS. Register W9 calls these "the per-mockup micro-details
// that carry honesty and are the easiest thing to drop." Six mockups grew
// twelve-plus unshared class names for six structurally distinct chips. Six
// screens re-deriving "what a disabled option looks like" is six chances to
// drop the reason and silently hide the option — which is the exact failure the
// contract writes down in prose beside `.cchip.off`:
//
//   "An option this widget cannot honestly offer is SHOWN, greyed, dashed, and
//    carries its reason behind an ⓘ. It is never dropped from the row and never
//    silently substituted with something that happens to have data."
//
// So: ONE entry point, `chip(spec)`. Six named thin calls into it. The disabled
// path cannot be reached without a reason, because the renderer refuses to emit
// a disabled chip that has none.
//
// THE FOUR RULES THAT DECIDE EVERY LINE BELOW
//
//   L2   NO SYNTHESIS. A chip renders what it is handed. There is no default
//        value, no placeholder count, no sample tone. An absent value prints
//        nothing where the value would be — never a zero.
//   A29  EVERY DATE IS UNBREAKABLE. Label/note prose goes through U-08's `pr()`
//        (escape → display register → non-breaking); a value or date run goes
//        through `nw()` (escape → non-breaking, ISO register preserved).
//        There is no code path in this file that emits an un-wrapped date.
//   A6   ONE PLACE EACH. The twelve legacy class names below exist in this file
//        and in `11-chips.css` and NOWHERE ELSE in the tree — as compatibility
//        aliases for markup ported verbatim out of an artifact. New code calls
//        the API and gets the canonical `.chp` vocabulary.
//   —    DELEGATED EVENTS ONLY. `data-action` + `data-*`; never an inline `on*`
//        handler, never `href="javascript:"`, never a bare `<a href>`.
//
// Pure string rendering. No DOM, no `await`, no `window.api`, no wall clock, no
// import-time side effect. Imports `lib.js` and U-08's `_shared/format.js` only.

import { escapeHtml } from '../lib.js';
// 1.9 Plan D, Task 13: the disabled chip's ⓘ and +N more are press-only
// popover triggers (ruling R68): a press, Enter, Space or I, never a hover.
import { popPressAttrs } from './kit/source-card.js';
import { pr, nw, exact } from '../adapters/_shared/format.js';

// ── the six variants ────────────────────────────────────────────────────────

/**
 * THE SIX. `.length === 6` is the density gate — a seventh spelling of "a small
 * labelled pill" is a variant that already exists under a different name.
 *
 *   select  the workhorse. on/off, multi-select with min·max·All,
 *           disabled-with-reason.            (`.cchip` TODAY · `.copt` EXPLORE)
 *   word    the inline editable word chip — the question-grammar chip that
 *           opens an option popover.                       (`.qchip` EXPLORE)
 *   fact    read-only, tone-coded, usually a `<b>` value.
 *                              (`.chip` CONNECTIONS · `.chip` SETTINGS)
 *   warn    the read-only honesty flag: `⚠ label` + its explanation.
 *                                                          (`.wchip` EXPLORE)
 *   filter  the single-select filter/nav row.
 *      (`.vchip` `.pchip` `.dcat` `.lanechip` `.cmchip` `.stchip` `.dchip` …)
 *   entity  status pip + label + `<b>` value.       (`.nchip` CONNECTIONS)
 */
export const CHIP_VARIANTS = Object.freeze(['select', 'word', 'fact', 'warn', 'filter', 'entity']);

/** The two presentations of the SELECT variant. Both are in the contract. */
export const CHIP_FORMS = Object.freeze(['pill', 'row']);

/**
 * The tone set, the union of the two `.chip` dialects, deduplicated.
 * CONNECTIONS: `zero` (a captured zero — a real reading), `miss` (no row was
 * captured — dashed, and NOT the same fact), `dedup` (peer rows collapsed).
 * SETTINGS:    `pend` `rec` `adm` `plan` `bad`.
 * EXPLORE `.dchip`: `up` `dn` `fl` — direction, kept because a direction is a
 * different claim from a status.
 *
 * `zero` and `miss` NEVER merge, and no tone is a substitute for another
 * (A4's rule, applied to the chip that carries it).
 */
export const CHIP_TONES = Object.freeze([
  'zero', 'miss', 'dedup', 'pend', 'rec', 'adm', 'plan', 'bad', 'up', 'dn', 'fl',
]);

/**
 * The twelve-plus legacy class names, mapped to what they became.
 *
 * This table is DOCUMENTATION and the acceptance grep's paper trail: a source
 * search for any of these strings must land here (or in `11-chips.css`'s alias
 * block) and nowhere else. `11-chips.css` declares each one as an alias
 * selector so markup pasted verbatim out of a mockup still resolves; the API
 * emits only the canonical class.
 *
 * `.chip` IS DELIBERATELY ABSENT — see CHIP_ALIAS_REFUSED below.
 */
export const CHIP_LEGACY_ALIASES = Object.freeze({
  cchip: 'chp chp--select',
  copt: 'chp chp--select chp--row',
  qchip: 'chp chp--word',
  wchip: 'chp chp--warn',
  vchip: 'chp chp--filter',
  pchip: 'chp chp--filter',
  dcat: 'chp chp--filter',
  lanechip: 'chp chp--filter',
  cmchip: 'chp chp--filter',
  stchip: 'chp chp--fact',
  tailchip: 'chp chp--fact',
  winchip: 'chp chp--fact',
  dchip: 'chp chp--fact',
  nchip: 'chp chp--entity',
});

/**
 * The one legacy name that is NOT aliased, and why.
 *
 * `.chip` is already taken in this tree by a different, live component — six
 * stylesheet partials declare it (`00-base.css:1959` onward, with `.on`,
 * `.active`, `.success/.warn/.muted/.error/.info/.sm` and a documented
 * dark-mode contrast exclusion pinned by `tests/ai-1-accent-tint-ink-sweep`)
 * and seven modules emit it. Aliasing the artifacts' `.chip` onto it would
 * overload one name with two meanings, which manifest rule 2 forbids, and would
 * repaint every existing chip in the product. A screen porting a CONNECTIONS or
 * SETTINGS fact chip calls `factChip()` and gets `.chp--fact`.
 */
export const CHIP_ALIAS_REFUSED = Object.freeze(['chip']);

// ── internals ───────────────────────────────────────────────────────────────

const has = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k);

/** A `data-*` key a caller may never turn into an arbitrary attribute name. */
const SAFE_DATA_KEY = /^[a-z0-9-]+$/;

/**
 * `data-*` attributes from a plain object. Keys are restricted to
 * `[a-z0-9-]` so a caller can never inject an attribute name, and `null` /
 * `undefined` values are DROPPED rather than printed as the strings "null" or
 * "undefined" — the same reason `figure()` refuses a non-finite number.
 */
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

/** An optional attribute: emitted only when there is something to say. */
function attr(name, value) {
  if (value == null || value === '') return '';
  return ' ' + name + '="' + escapeHtml(String(value)) + '"';
}

/**
 * The value cell. A number prints through U-08's `exact()` (H-11: a compact
 * form is only ever a companion to an exact one, and a chip is too small to
 * carry both, so the chip carries the exact one). A string prints unbreakable.
 * A non-finite value prints NOTHING — never a zero (H-2).
 */
function valueHTML(value) {
  if (value == null) return '';
  if (typeof value === 'number') {
    const s = exact(value);
    return s === '' ? '' : '<b class="chp__v">' + nw(s) + '</b>';
  }
  const s = String(value);
  return s === '' ? '' : '<b class="chp__v">' + nw(s) + '</b>';
}

/**
 * The reason affordance on a disabled chip. Two forms, both from the contract:
 *   pop  → `.whyq` ⓘ, `data-action="pop"` (U-10's trigger contract). TODAY's
 *          cfg sheet, where the reason is a composed sentence in the registry.
 *   text → `.hz` + `title=` (CONNECTIONS/SETTINGS' cheaper idiom, ported as
 *          drawn) rendered as the chip's own `title`, plus a visible `.chp__note`
 *          when the caller passes one.
 *
 * There is no third form and no empty form: `chip()` refuses to emit a disabled
 * chip with neither. A disabled option with no stated reason is indistinguishable
 * from a bug, and hiding it is the failure this whole variant exists to prevent.
 */
function reasonHTML(reason, label) {
  if (!reason) return '';
  if (typeof reason === 'string') return '';
  if (!reason.pop) return '';
  return (
    '<button class="whyq" type="button" data-action="pop"' +
    popPressAttrs({ pop: reason.pop }) +
    attr('aria-label', 'Why ' + String(label == null ? 'this option' : label) + ' is unavailable') +
    '>ⓘ</button>'
  );
}

/** The reason as a `title` string, for the `.hz` idiom. */
function reasonTitle(reason) {
  if (!reason) return '';
  if (typeof reason === 'string') return reason;
  return reason.text || '';
}

// ── THE ONE API ─────────────────────────────────────────────────────────────

/**
 * chip(spec) → the HTML string for one chip, in any of the six variants.
 *
 * spec:
 *   variant   one of CHIP_VARIANTS. Default `'fact'`.
 *   form      `'pill'` (default) or `'row'` — the SELECT variant's two
 *             presentations. `'row'` is EXPLORE's `.copt` option row.
 *   label     the chip's own words. Prose: routed through `pr()`.
 *   value     the `<b>` cell. A number prints exact; absent prints nothing.
 *   count     a secondary count, quieter than `value` (EXPLORE's `.pchip .cnt`).
 *   note      a trailing note (EXPLORE's `.copt .cnote` — the reason line).
 *   glyph     a leading glyph, printed verbatim. `warn` supplies `⚠` itself.
 *   tone      one of CHIP_TONES.
 *   on        selected / pressed.
 *   disabled  shown, greyed, dashed, and carrying its reason. NEVER dropped.
 *   reason    `{ pop: '<key>' }` or `{ text: '…' }` or a plain string.
 *             REQUIRED when `disabled` is true.
 *   swatch    a CSS colour for the legend square (TODAY's `.lgs`).
 *   pip       `'up'` | `'off'` — the status dot (CONNECTIONS' `.pipd`).
 *   help      an explanation carried on `title` with the `.hz` cursor.
 *   pop       a popover key: renders a `.whyq` ⓘ beside the label.
 *   action    the delegated `data-action` name. Its presence makes the chip a
 *             `<button>`; without it the chip is an inert `<span>`.
 *   data      `{ k: v }` → `data-k="v"`. Keys restricted to `[a-z0-9-]`.
 *   id        an element id.
 *   className extra classes, appended verbatim (static literals only).
 *   ariaLabel an accessible name when the visible label is a glyph or a count.
 *
 * Returns `''` for a chip with nothing to say (no label, no value, no glyph) —
 * an empty pill is a hole in a row, not a state.
 */
export function chip(spec = {}) {
  const variant = CHIP_VARIANTS.indexOf(spec.variant) >= 0 ? spec.variant : 'fact';
  const form = variant === 'select' && spec.form === 'row' ? 'row' : 'pill';

  const label = spec.label == null ? '' : String(spec.label);
  const glyph = variant === 'warn' ? '⚠' : spec.glyph == null ? '' : String(spec.glyph);
  const valueBody = valueHTML(has(spec, 'value') ? spec.value : null);

  if (label === '' && valueBody === '' && glyph === '') return '';

  const disabled = spec.disabled === true;
  const reason = spec.reason;

  // A disabled chip with no reason is refused outright. This is the one hard
  // refusal in the file: the alternative — printing it greyed and silent — is
  // the failure mode the contract names in prose, and a soft fallback here
  // would let it back in through every screen that forgets.
  if (disabled && !reason) return '';

  const classes = ['chp', 'chp--' + variant];
  if (form === 'row') classes.push('chp--row');
  if (spec.on === true) classes.push('on');
  if (disabled) classes.push('off');
  if (spec.tone && CHIP_TONES.indexOf(spec.tone) >= 0) classes.push('chp--t-' + spec.tone);
  const title = spec.help || reasonTitle(reason);
  if (title) classes.push('hz');
  if (spec.className) classes.push(String(spec.className));

  let body = '';
  if (spec.swatch) {
    // The swatch is a paint value and never reaches a style attribute raw: it
    // is escaped, and a value carrying a `"` or `;` cannot break out of the
    // declaration. A caller passing a token name (`var(--chart-2)`) is the
    // intended form.
    body += '<span class="chp__sw" style="background:' + escapeHtml(String(spec.swatch)) + '" aria-hidden="true"></span>';
  }
  if (spec.pip === 'up' || spec.pip === 'off') {
    body += '<span class="chp__pip ' + spec.pip + '" aria-hidden="true"></span>';
  }
  if (glyph) body += '<span class="chp__g" aria-hidden="true">' + escapeHtml(glyph) + '</span>';
  if (label) body += '<span class="chp__l">' + pr(label) + '</span>';
  if (valueBody) body += valueBody;
  if (spec.count != null && Number.isFinite(Number(spec.count))) {
    body += '<span class="chp__cnt">' + nw(exact(Number(spec.count))) + '</span>';
  }
  // A DISABLED CHIP ALWAYS STATES ITS REASON ON SCREEN. With a `pop` reason
  // that is the ⓘ below; with a `text` reason the sentence is printed as the
  // chip's own note rather than living only in a `title`, because a `title` on
  // a non-focusable, non-hoverable element is a reason nobody can reach — and
  // an unreachable reason is the same failure as no reason at all.
  const note = spec.note != null && spec.note !== ''
    ? spec.note
    : (disabled ? reasonTitle(reason) : '');
  if (note) body += '<span class="chp__note">' + pr(note) + '</span>';
  if (variant === 'word') body += '<span class="chp__car" aria-hidden="true">▾</span>';
  if (disabled) body += reasonHTML(reason, label);
  else if (spec.pop) body += reasonHTML({ pop: spec.pop }, label);

  const common =
    attr('id', spec.id) +
    attr('title', title) +
    attr('aria-label', spec.ariaLabel) +
    dataAttrs(spec.data);

  // INERT FORMS. A fact/warn/entity chip is a statement, not a control, and a
  // disabled select chip is deliberately NOT a disabled <button> — the contract
  // draws it as a `<span>` carrying its own ⓘ button, so the reason stays
  // reachable by keyboard while the option itself is not pressable.
  if (!spec.action || disabled) {
    return (
      '<span class="' + classes.join(' ') + '"' + common +
      (disabled ? ' aria-disabled="true"' : '') +
      '>' + body + '</span>'
    );
  }

  const cls = classes.join(' ');
  const act = attr('data-action', spec.action);

  if (form === 'row') {
    // EXPLORE's option row lives inside a popover listbox.
    return (
      '<button class="' + cls + '" type="button" role="option" aria-selected="' +
      (spec.on === true ? 'true' : 'false') + '"' + act + common + '>' + body + '</button>'
    );
  }
  if (variant === 'word') {
    return (
      '<button class="' + cls + '" type="button" aria-haspopup="listbox" aria-expanded="' +
      (spec.expanded === true ? 'true' : 'false') + '"' + act + common + '>' + body + '</button>'
    );
  }
  if (variant === 'select' || variant === 'filter') {
    return (
      '<button class="' + cls + '" type="button" aria-pressed="' +
      (spec.on === true ? 'true' : 'false') + '"' + act + common + '>' + body + '</button>'
    );
  }
  return '<button class="' + cls + '" type="button"' + act + common + '>' + body + '</button>';
}

// ── the six named calls ─────────────────────────────────────────────────────
// Each is `chip()` with its variant bound. They exist so a call site reads as
// the thing it is, and so the six are countable in a source grep.

/** The workhorse: on/off, multi-select, disabled-with-reason. */
export function selectChip(spec = {}) {
  return chip({ ...spec, variant: 'select' });
}

/** The inline editable word chip — the question-grammar chip. */
export function wordChip(spec = {}) {
  return chip({ ...spec, variant: 'word' });
}

/** The read-only, tone-coded fact chip. */
export function factChip(spec = {}) {
  return chip({ ...spec, variant: 'fact' });
}

/** The read-only honesty flag: `⚠ label`, with its explanation on hover/focus. */
export function warnChip(spec = {}) {
  return chip({ ...spec, variant: 'warn' });
}

/** The single-select filter/nav chip. */
export function filterChip(spec = {}) {
  return chip({ ...spec, variant: 'filter' });
}

/** Status pip + label + value. */
export function entityChip(spec = {}) {
  return chip({ ...spec, variant: 'entity' });
}

/**
 * chipRow(chips, opts) → the flex-wrap container every chip row uses.
 * `chips` may be an array of HTML strings or one string. Empty in, empty out —
 * an empty row prints no container, so a screen cannot leave a bare gap where
 * a group of chips would have been.
 */
export function chipRow(chips, opts = {}) {
  const list = (Array.isArray(chips) ? chips : [chips]).filter((s) => typeof s === 'string' && s !== '');
  if (!list.length) return '';
  const cls = ['chps'];
  if (opts.className) cls.push(String(opts.className));
  return (
    '<div class="' + cls.join(' ') + '"' +
    attr('role', opts.role) +
    attr('aria-label', opts.ariaLabel) +
    dataAttrs(opts.data) +
    '>' + list.join('') + '</div>'
  );
}

// ── the selection algebra: min · max · All ──────────────────────────────────

/**
 * chipGroupState(spec) → what each option's chip should say, without rendering.
 *
 * Ported from TODAY-REFINED.html:7423-7424 (`allOn`) and :6203 (`legal`).
 * A screen that needs to DECIDE imports this; a screen that needs to RENDER
 * calls `chipGroup`. Same split, same reason, as U-09's `typed-null` /
 * `absence` pair.
 *
 * spec: { options, selected, kind }
 *   options   `[{ v, label, disabled, reason, all, swatch, note }]`
 *   selected  the current value (single) or array of values (multi)
 *   kind      `'single'` (default) | `'multi'`
 *
 * Returns `{ options: [{ …, on, isAll }], allOn, legal, count }`.
 * `legal` excludes the All pseudo-option and every disabled option — it is what
 * "all of them" actually means, and is what `chipToggle` selects.
 */
export function chipGroupState(spec = {}) {
  const kind = spec.kind === 'multi' ? 'multi' : 'single';
  const options = Array.isArray(spec.options) ? spec.options : [];
  const sel = kind === 'multi'
    ? (Array.isArray(spec.selected) ? spec.selected.slice() : [])
    : spec.selected;

  const legal = options.filter((o) => !o.disabled && !o.all).map((o) => o.v);
  const allOn = kind === 'multi' && legal.length > 0 && legal.every((v) => sel.indexOf(v) >= 0);

  const out = options.map((o) => {
    const isAll = o.all === true;
    const on = kind === 'multi'
      ? (isAll ? allOn : sel.indexOf(o.v) >= 0)
      : sel === o.v;
    return { ...o, on, isAll };
  });

  return { options: out, allOn, legal, count: kind === 'multi' ? sel.length : (sel == null ? 0 : 1) };
}

/**
 * chipToggle(selected, value, opts) → the next selection, and what to say.
 *
 * The min · max · All algebra, ported from TODAY-REFINED.html:7576-7607. It is
 * here rather than in each screen because the three refusals are the honest
 * part: a group that silently drops below its minimum, or silently ignores a
 * click past its maximum, teaches the owner that the control is broken.
 *
 * opts: { kind, min, max, options, defaults, noun }
 *   min       default 1. The floor a multi-select may not fall through.
 *   max       optional ceiling.
 *   options   the same list `chipGroupState` takes — needed for `All` and to
 *             refuse a disabled value.
 *   defaults  what un-toggling `All` falls back to (the artifact's own rule:
 *             un-toggling has to leave a legal selection, so it restores the
 *             template's default set). Falls back to the first legal value.
 *   noun      what the members are called in the two `All` messages.
 *
 * Returns `{ next, changed, refused, message }`.
 *   `refused` is true when the selection did NOT move and the caller must
 *   announce `message` instead of re-rendering as if something happened.
 */
export function chipToggle(selected, value, opts = {}) {
  const kind = opts.kind === 'multi' ? 'multi' : 'single';
  const options = Array.isArray(opts.options) ? opts.options : [];
  const opt = options.filter((o) => String(o.v) === String(value))[0];
  const noun = opts.noun ? String(opts.noun) : '';
  const nounOf = (n) => (noun ? n + ' ' + noun : String(n));

  if (!opt || opt.disabled) {
    return { next: selected, changed: false, refused: false, message: '' };
  }

  const legal = options.filter((o) => !o.disabled && !o.all).map((o) => o.v);

  if (kind !== 'multi') {
    if (selected === opt.v) return { next: selected, changed: false, refused: false, message: '' };
    return {
      next: opt.v,
      changed: true,
      refused: false,
      message: (opt.label == null ? String(opt.v) : String(opt.label)) + ' selected.',
    };
  }

  const cur = Array.isArray(selected) ? selected.slice() : [];
  const label = opt.label == null ? String(opt.v) : String(opt.label);

  if (opt.all) {
    if (cur.length === legal.length) {
      const back = (Array.isArray(opts.defaults) ? opts.defaults : [])
        .filter((v) => legal.indexOf(v) >= 0);
      const next = back.length ? back : (legal.length ? [legal[0]] : []);
      return {
        next,
        changed: true,
        refused: false,
        message: 'Selection reset to ' + nounOf(next.length) + '.',
      };
    }
    return {
      next: legal.slice(),
      changed: true,
      refused: false,
      message: 'All ' + nounOf(legal.length) + ' selected.',
    };
  }

  const min = Number.isFinite(Number(opts.min)) ? Number(opts.min) : 1;
  const at = cur.indexOf(opt.v);
  if (at >= 0) {
    if (cur.length <= min) {
      return {
        next: cur,
        changed: false,
        refused: true,
        message: 'At least ' + min + ' must stay selected, so ' + label + ' was kept.',
      };
    }
    cur.splice(at, 1);
    return { next: cur, changed: true, refused: false, message: label + ' removed · ' + cur.length + ' selected.' };
  }
  if (opts.max && cur.length >= Number(opts.max)) {
    return {
      next: cur,
      changed: false,
      refused: true,
      message: 'At most ' + Number(opts.max) + ' can be selected. Remove one first.',
    };
  }
  cur.push(opt.v);
  return { next: cur, changed: true, refused: false, message: label + ' added · ' + cur.length + ' selected.' };
}

/**
 * chipGroup(spec) → a whole selectable row, states resolved.
 *
 * spec: everything `chipGroupState` takes, plus
 *   variant   `'select'` (default) or `'filter'`
 *   form      `'pill'` | `'row'`
 *   action    the delegated action every chip in the group carries
 *   data      shared `data-*` merged UNDER each option's own `data`
 *   valueKey  the `data-*` key the option's value rides on. Default `'v'`.
 *   ariaLabel the group's accessible name.
 *
 * An option carrying `disabled: true` and no `reason` is dropped by `chip()`,
 * not by this function — the refusal lives in exactly one place.
 */
export function chipGroup(spec = {}) {
  const st = chipGroupState(spec);
  const variant = spec.variant === 'filter' ? 'filter' : 'select';
  const valueKey = SAFE_DATA_KEY.test(String(spec.valueKey || 'v')) ? String(spec.valueKey || 'v') : 'v';
  const chips = st.options.map((o) =>
    chip({
      variant,
      form: spec.form,
      label: o.label == null ? String(o.v) : o.label,
      note: o.note,
      swatch: o.swatch,
      glyph: o.glyph,
      on: o.on,
      disabled: o.disabled === true,
      reason: o.reason,
      action: spec.action,
      data: { ...(spec.data || {}), [valueKey]: o.v },
    })
  );
  return chipRow(chips, {
    className: spec.className,
    role: spec.form === 'row' ? 'listbox' : (spec.role || 'group'),
    ariaLabel: spec.ariaLabel,
  });
}

// ── THE OVERFLOW AFFORDANCE — a truncated list is NEVER silently truncated ──

/**
 * moreLink(n, target, what) → the route to the rest of a truncated list.
 *
 * TODAY-REFINED.html:4579 verbatim in shape and copy: `+N more {what} →`.
 *
 * RECORDED DEVIATION (L1) — D-U12-1. The artifact emits
 * `<a class="wmore" href="EXPLORE-REFINED.html">`, because a mockup navigates
 * between static pages. This renderer navigates by delegated `data-action`, and
 * a bare `<a href>` here would either be dead or would navigate the Electron
 * window out of the app. Same call, same class, same copy, same arrow — a
 * `<button data-action>` instead of an `<a href>`. This is U-10's `.pact`
 * deviation, for the same reason.
 *
 * `target`: `{ action, data }`. Returns `''` for `n <= 0` — there is no
 * "+0 more".
 */
export function moreLink(n, target, what) {
  const count = Number(n);
  if (!Number.isFinite(count) || count <= 0) return '';
  const act = target && target.action ? String(target.action) : '';
  if (!act) return '';
  const words = '+' + count + ' more ' + (what == null ? '' : String(what));
  return (
    '<button class="wmore" type="button"' + attr('data-action', act) + dataAttrs(target.data) +
    attr('aria-label', words.trim()) + '>' +
    nw(words.trim()) + '<i class="wmore__arw" aria-hidden="true">→</i></button>'
  );
}

/**
 * morePop(n, popKey, what) → the same sentence where there is no page to go to,
 * opening the ⓘ popover that holds the remaining rows instead.
 * TODAY-REFINED.html:4584 verbatim.
 */
export function morePop(n, popKey, what) {
  const count = Number(n);
  if (!Number.isFinite(count) || count <= 0) return '';
  if (!popKey) return '';
  const noun = what == null ? '' : String(what);
  const words = ('+' + count + ' more ' + noun).trim();
  return (
    '<button class="wmore" type="button" data-action="pop"' + popPressAttrs({ pop: popKey }) +
    attr('aria-label', 'Show the remaining ' + count + ' ' + noun) + '>' +
    nw(words) + '<i class="wmore__arw" aria-hidden="true">ⓘ</i></button>'
  );
}
