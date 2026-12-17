// screens/settings/row.js — U-70: the Settings ROW CHASSIS and its control
// primitives.
//
// CONTRACT (read-only, owner checkout):
//   /Users/jdoe/Desktop/Fanmetrics Alpha/SETTINGS-REFINED.html
//     row(o)                  :434   — SLOT S2, the four-slot row
//     panel(o)                :450   — the section's bounded region
//     disc(id,label,body)     :461   — progressive disclosure, one question/row
//     head(title,sub,stamp,tip) :470 — the section head + FRESHNESS stamp
//     tog / sel / seg         :443-445
//     GLYPH                   :386   — the six-glyph state vocabulary
//
// ── THE GLYPH TABLE IS NOT DECLARED HERE, DELIBERATELY ─────────────────────
// U-70's brief asks for "row/panel/disc/head + the glyph table" in this file so
// that the ROW and the RAIL LEGEND cannot drift into two copies. U-12 landed
// that exact table first, as `GLYPH_MARKS` / `GLYPH_KEYS` / `glyphMark()` /
// `glyphLegend()` in `components/stamp.js` (VOCABULARY-MANIFEST §5, "GLYPH_MARKS
// — Six shapes, six meanings, SETTINGS-REFINED.html:386-393 verbatim. The third
// field is THE READING — what the legend prints AND what the mark says on hover
// — so the two can never drift").
//
// Re-declaring it here would be the per-surface reimplementation register A6
// forbids and would create precisely the drift the mechanism exists to prevent.
// So this file is ONE OF THE TWO IMPORTERS of that single definition:
//
//     components/stamp.js  ──glyphMark()──▶  screens/settings/row.js   (the row)
//                          ──glyphLegend()─▶ screens/settings/rail.js  (the legend)
//
// ONE definition, TWO importers. That is acceptance (a), asserted by source read.
//
// ── ESCAPING CONTRACT (every value on this surface crosses IPC) ────────────
//   label · help · prov · note prose  → U-08's `pr()`   (escaped, A29 dates)
//   val / stamp text                  → U-08's `nw()`   (escaped, unbreakable)
//   every attribute value             → `escapeHtml()`
//   `ctl` / `body` / `valHtml`        → TRUSTED HTML, and the ONLY trusted
//                                       slots: they carry the output of the
//                                       primitives below, never a raw datum.
// There is no code path here that interpolates an unescaped string into text.

import { escapeHtml } from '../../lib.js';
import { pr, nw } from '../../adapters/_shared/format.js';
import { glyphMark } from '../../components/stamp.js';
import { chip } from '../../components/chips.js';
import { selectWidget } from '../../components/dropdown.js';
import { infoTip } from '../../components/figure-kit.js';

// The section-body slots a caller may hand raw HTML to. Named here so the
// security audit has one list to check rather than a scan of every call site.
export const TRUSTED_SLOTS = Object.freeze(['ctl', 'valHtml', 'body', 'foot']);

function attr(name, value) {
  if (value == null || value === '') return '';
  return ` ${name}="${escapeHtml(String(value))}"`;
}

/**
 * SLOT S2 — the settings row (1.6: DESIGN-1.6 §5.9 "rows plate: label 600 plus
 * one sentence, control trailing").
 *
 *   label + help   o.label (600), o.help (the one sentence), o.tag
 *   value/control  o.ctl (a primitive) | o.valHtml | o.val (prose), trailing
 *   provenance     o.prov — a quiet sentence saying where the value comes from
 *   scope          o.scope — a per-row scope line, only where the row's scope
 *                  differs from its section's ("Saved on this Mac only")
 *
 * 2026-09-25 optimize-16 w1a: the leading state glyph is gone from ordinary
 * rows — a row's state is its control's position and its sentence. Only a row
 * that reports a real problem (`state: 'bad'`) keeps a mark, next to the label,
 * because a status colour is always paired with a glyph or a word (§4.8).
 */
export function row(o = {}) {
  const control = o.ctl
    ? `<div class="sn-ctl">${o.ctl}</div>`
    : (o.valHtml
      ? `<div class="sn-val${o.dim ? ' sn-dim' : ''}">${o.valHtml}</div>`
      : (o.val != null && o.val !== ''
        ? `<div class="sn-val${o.dim ? ' sn-dim' : ''}">${nw(String(o.val))}</div>`
        : ''));

  const tag = o.tag
    ? ` ${chip({ variant: 'word', label: o.tag, tone: o.tagTone || 'plan' })}`
    : '';

  const help = o.help
    ? `<div class="sn-help${o.helpTip ? ' sn-hz' : ''}"${attr('title', o.helpTip)}>${pr(String(o.help))}</div>`
    : '';

  const prov = o.prov ? `<div class="sn-prov">${pr(String(o.prov))}</div>` : '';
  const scope = o.scope ? `<div class="sn-rscope">${pr(String(o.scope))}</div>` : '';
  const mark = o.state === 'bad' ? glyphMark('bad') : '';

  // `tip` — a long explanation lives behind an ⓘ on the label, not as a paragraph.
  const tip = o.tip ? infoTip(String(o.tip), { label: `About ${String(o.label == null ? 'this setting' : o.label)}` }) : '';
  return `<div class="sn-row"${attr('data-row', o.id)}>`
    + `<div class="sn-lab">${mark}<span class="sn-rt">${pr(String(o.label == null ? '' : o.label))}</span>${tag}${tip}</div>`
    + control
    + help
    + prov
    + scope
    + '</div>';
}

/**
 * panel(o) — one titled group of rows inside a page.
 *
 *   title          the group heading (15.5/650)
 *   sub            the question this group answers, in the owner's words
 *   scope          'Saved on this Mac only' / 'Shared with your team' — where
 *                  what is set here lives (§5.9 scope copy)
 *   body           TRUSTED HTML — rows built by `row()` above, drawn on one
 *                  OPAQUE plate (no glass on Settings panes, §2.1)
 *   foot           a short line under the plate, `footTip` its long form
 *
 *   kick           a short, quiet status line beside the heading ("counted
 *                  4 min ago") — sentence case, never an uppercase kicker
 *
 * Retired 2026-09-25 (optimize-16 w1a): the panel `stamp` (engineering
 * headlines — "DEVICE-LOCAL · NOT PART OF…") and the repo-path `src` note.
 * They are accepted and ignored; the scope line says where a value lives in
 * words instead.
 */
// The scope the current page's head already chips (set by head(), which every
// page renders before its panels). A panel with the same scope does not repeat it.
let pageScope = '';

export function panel(o = {}) {
  // 1.7 anatomy: the head is ONE line — title, the question behind an ⓘ, the
  // scope as one chip, the status word trailing. No stacked sub-sentences.
  // The scope's first sentence is the chip; anything after it goes behind the ⓘ.
  const scopeFull = o.scope ? String(o.scope) : '';
  const cut = scopeFull.indexOf('. ');
  const scopeHead = (cut > 0 ? scopeFull.slice(0, cut + 1) : scopeFull).replace(/\.$/, '');
  const scopeRest = cut > 0 ? scopeFull.slice(cut + 2) : '';
  // One fact per screen: the Mac-only scope is the Settings default and is stated
  // once, as the page-head chip. A panel chips its scope only when it differs.
  const isDefaultScope = pageScope !== '' && scopeHead === pageScope;
  const scopeChip = scopeHead && !isDefaultScope ? `<span class="sn-pscope">${pr(scopeHead)}</span>` : '';
  const tip = infoTip([o.sub, scopeRest, o.more].filter(Boolean).map(String).join(' '), { label: 'About this group' });
  const kick = o.kick ? `<span class="sn-pk">${pr(String(o.kick))}</span>` : '';
  // The foot lives INSIDE the plate as one line under a hairline (anatomy §3);
  // anything longer than a line is passed as `more` and sits behind the ⓘ.
  const foot = o.foot
    ? `<div class="sn-fnote${o.footTip ? ' sn-hz' : ''}"${attr('title', o.footTip)}>${pr(String(o.foot))}</div>`
    : '';
  // `labelId` lets a surface with its own id namespace (Appearance: `apset-`)
  // name its heading inside that namespace.
  const titleId = o.labelId || (o.id ? `snp-${o.id}` : null);
  // `embed` frames a delegated legacy body (account, personas) inside the plate.
  const inner = o.embed && o.body ? `<div class="sn-embed">${o.body}</div>` : o.body;
  const plate = (inner || foot) ? `<div class="sn-plate">${inner || ''}${foot}</div>` : '';
  return `<section class="sn-panel"${attr('data-panel', o.id)}${attr('aria-labelledby', titleId)}>`
    + `<div class="sn-phead"><div class="sn-ptrow"><h2 class="sn-pt"${attr('id', titleId)}>${pr(String(o.title == null ? '' : o.title))}</h2>`
    + `${tip}<span class="sn-pend">${scopeChip}${kick}</span></div></div>`
    + plate
    + '</section>';
}

/**
 * disc(id, label, body, open) — progressive disclosure.
 *
 * The open/closed bit is STATE the caller owns (`ctx.settingsDisc`), threaded in
 * rather than read from a module-level map: a pure renderer never reaches for
 * state a screen owns.
 */
export function disc(id, label, body, open) {
  const isOpen = !!open;
  const bodyId = id ? `snd-${id}` : null;
  return `<div class="sn-disc${isOpen ? ' sn-open' : ''}">`
    + `<button class="sn-dhd" type="button" data-action="disc"${attr('data-id', id)}`
    + ` aria-expanded="${isOpen ? 'true' : 'false'}"${attr('aria-controls', bodyId)}>`
    + '<span class="sn-dcar" aria-hidden="true"></span>'
    + pr(String(label == null ? '' : label))
    + '</button>'
    + `<div class="sn-dbody"${attr('id', bodyId)}${isOpen ? '' : ' hidden'}>${body || ''}</div>`
    + '</div>';
}

/**
 * how({id, summary, body, open}) — the "How this works" disclosure.
 *
 * Explanatory doctrine does not sit between a section's controls as
 * paragraphs. It collapses behind one disclosure whose one-line summary stays
 * visible, so the page reads as its controls first.
 */
export function how(o = {}) {
  const summary = o.summary
    ? `<p class="sn-howsum">${pr(String(o.summary))}</p>`
    : '';
  return '<div class="sn-how">'
    + summary
    + disc(o.id, o.label || 'How this works', o.body, o.open)
    + '</div>';
}

/**
 * head({title, sub, scope, tip}) — the page head: the title (it matches the
 * sidebar name), the QUESTION the page answers, and the page's scope line.
 *
 * `stamp` is retired (2026-09-25 optimize-16 w1a): the uppercase engineering
 * stamps are gone from Settings heads; it is accepted and ignored.
 */
export function head(o = {}) {
  // Title on one line; the question (and any page-level scope) sit behind an ⓘ
  // so the scope fact is not printed again above the panels that state it.
  // A page whose panels carry no scope of their own (Calendars) states it once,
  // as a chip on the title line; every other page's panels state theirs.
  pageScope = o.scope ? String(o.scope) : '';
  const scopeChip = o.scope ? `<span class="sn-pend"><span class="sn-pscope">${pr(String(o.scope))}</span></span>` : '';
  const tip = infoTip(o.sub ? String(o.sub) : '', { label: 'About this page' });
  return '<header class="sn-head">'
    + `<h1 class="sn-title">${pr(String(o.title == null ? '' : o.title))}</h1>${tip}${scopeChip}`
    + '</header>';
}

/** The two scope sentences (§5.9), one spelling each. */
export const SCOPE_MAC = 'Saved on this Mac only';
export const SCOPE_TEAM = 'Shared with your team';
/**
 * The scope line of a group that holds nothing to set (build facts, engine
 * decisions, a received-evidence ledger): it says so, then where the facts are
 * read from, instead of borrowing a "Saved…" sentence that would imply a
 * choice. 2026-09-25 optimize-16 w1a (fix round).
 */
export const SCOPE_READONLY = 'Nothing to set here';

/**
 * unreadRow({ id, label, help }) — the one failed-read row (§5.9: "a failed
 * read shows 'Couldn't read this setting · Retry', never a default").
 *
 * No control is drawn in a position the page cannot vouch for; the trailing
 * slot is the Retry button instead (`sn-retry-read`, screens/settings/
 * handlers.js), which drops the cached settings read and re-runs the route
 * loader and the open page's own loader.
 */
export const UNREAD_TEXT = 'Couldn’t read this setting';

export function unreadRow(o = {}) {
  return row({
    id: o.id,
    label: o.label,
    valHtml: `<span class="sn-unread">${nw(UNREAD_TEXT)}</span>`
      + '<span class="sn-unread-sep" aria-hidden="true"> · </span>'
      + btn({
        action: 'sn-retry-read',
        tone: 'ghost',
        label: 'Retry',
        ariaLabel: `Retry reading ${String(o.label == null ? 'this setting' : o.label)}`,
      }),
    help: o.help || 'The saved choice didn’t load, so no switch is shown in a position it can’t vouch for. '
      + 'Retry reads it again.',
  });
}

/**
 * readSettings(s) — the settings bundle, or null when it was not read.
 *
 * `loadSettingsBundle()` answers a failed read with `{}` (and the page loaders
 * add `.catch(() => ({}))`), while a real read always carries the store's
 * keys. So an empty object is "not read", never "all defaults": every live
 * control that reads the bundle goes through this and draws `unreadRow` on
 * null (§5.9 "a failed read shows 'Couldn't read this setting · Retry', never
 * a default"). 2026-09-25 optimize-16 w1ai-b.
 */
export function readSettings(s) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
  return Object.keys(s).length ? s : null;
}

// ── control primitives ──────────────────────────────────────────────────────
//
// O18 — THE SECOND REQUIRED MECHANICAL TRANSLATION. In the mockup every
// non-state control is `data-action="noop"` and a footer banner says nothing on
// the page writes to a store. In the port these become real IPC-backed controls
// and THE BANNER DOES NOT SURVIVE. So there is no `noop` default anywhere below:
// `action` is REQUIRED, and a control with no real channel behind it does not
// render as a fake working control — the row renders its typed glyph
// (`◌ never configured` / `— not applicable` / `◆ decision pending`) and no
// control at all. A primitive called without an action returns '' rather than
// emitting a dead affordance.

/**
 * tog — the switch. `role="switch"` + `aria-checked`, and an accessible name of
 * its own: the visible label lives in a sibling slot that is not
 * programmatically associated with it.
 */
export function tog(o = {}) {
  if (!o.action) return '';
  const on = !!o.on;
  const name = o.label ? `${String(o.label)}, ${on ? 'on' : 'off'}` : (on ? 'On' : 'Off');
  return `<button class="sn-tog${on ? ' sn-on' : ''}" type="button" role="switch"`
    + ` aria-checked="${on ? 'true' : 'false'}"`
    + attr('aria-label', name)
    + attr('data-action', o.action)
    + attr('data-key', o.key)
    + (o.disabled ? ' disabled' : '')
    + attr('title', o.reason)
    + '></button>';
}

/**
 * seg — the segmented control. A real `<button>` per segment with
 * `aria-pressed`, inside a `role="group"`, so the current value is announced
 * rather than carried by ink alone.
 */
export function seg(o = {}) {
  const opts = Array.isArray(o.options) ? o.options : [];
  if (!o.action || opts.length === 0) return '';
  const cur = o.current == null ? '' : String(o.current);
  const body = opts.map((opt) => {
    const value = typeof opt === 'string' ? opt : String(opt.value == null ? '' : opt.value);
    const label = typeof opt === 'string' ? opt : String(opt.label == null ? value : opt.label);
    const on = value === cur;
    return `<button class="sn-segb${on ? ' sn-on' : ''}" type="button"`
      + ` aria-pressed="${on ? 'true' : 'false'}"`
      + attr('data-action', o.action)
      + attr('data-key', o.key)
      + attr('data-value', value)
      + (o.disabled ? ' disabled' : '')
      + `>${pr(label)}</button>`;
  }).join('');
  return `<div class="sn-seg${o.disabled ? ' sn-dis' : ''}" role="group"${attr('aria-label', o.ariaLabel)}>${body}</div>`;
}

/**
 * sel — the dropdown. ROUTES THROUGH U-11 AND ONLY U-11.
 *
 * Acceptance (b), and it is mechanical: a grep of this file for the opening tag
 * of a native select or option element returns nothing — including this comment,
 * which is why it names them in words. Every menu on this surface is
 * `components/dropdown.js`'s anchored glass menu, which owns the trigger, the
 * body-portalled `.pop.lg.lg--overlay` menu, the roving focus and the full
 * ARIA/keyboard model. The hidden native-select carrier that widget maintains
 * internally is U-11's own contract
 * (`.sa-select-hidden`, pinned by its tests) — the acceptance line is about this
 * surface emitting no NATIVE select of its own, and it emits none.
 *
 * THAT READING IS NOW THE RULED ONE, NOT A SELF-CERTIFICATION. The collision
 * between U-70's acceptance line and U-11's frozen carrier was escalated as
 * D-U70-7 / SD-U70-4 / CQ-U70-2 and RULED by the director as FR-5 (2026-08-18):
 * the visually-hidden native select carrier inside the `sa-dd` engine is
 * COMPLIANT — "no native select" means none PRESENTED to the user (visible or
 * UA-styled) — and acceptance (b) is amended to "zero native select element
 * presented to the user; the sa-dd hidden backing control is exempt." The
 * ruling is explicit that the carrier must NOT be removed and the dropdown
 * engine must NOT be bypassed to satisfy an over-literal reading. Neither file
 * was edited, before or after the ruling.
 *
 * What the ruling leaves this file owing, and what it satisfies:
 *   - this file constructs no select or option element — a grep for either
 *     opening tag returns nothing, INCLUDING from this comment, which is why
 *     it keeps naming them in words;
 *   - the control PRESENTED is `sa-dd`'s combobox BUTTON; the carrier is
 *     `aria-hidden="true" tabindex="-1"`, so it is unreachable by pointer, by
 *     tab order and by the accessibility tree.
 */
export function sel(o = {}) {
  const opts = Array.isArray(o.options) ? o.options : [];
  if (!o.action || opts.length === 0) return '';
  return selectWidget(o.action, opts, o.current, {
    ariaLabel: o.ariaLabel || o.label || '',
    dataAttrs: o.dataAttrs || '',
    size: 'sm',
    disabled: !!o.disabled,
    searchable: !!o.searchable,
    multiple: !!o.multiple,
    triggerLabel: o.triggerLabel == null ? null : o.triggerLabel,
  });
}

/** btn — the row's action button. Ghost and danger tones, one shape. */
export function btn(o = {}) {
  if (!o.action) return '';
  const tone = o.tone === 'ghost' ? ' sn-ghost' : (o.tone === 'danger' ? ' sn-red' : '');
  return `<button class="sn-btn${tone}" type="button"`
    + attr('data-action', o.action)
    + attr('data-key', o.key)
    + attr('data-value', o.value)
    + (o.disabled ? ' disabled' : '')
    + attr('title', o.reason)
    + attr('aria-label', o.ariaLabel)
    + `>${pr(String(o.label == null ? '' : o.label))}</button>`;
}

/**
 * txtf — the text field. `value` is an attribute, so it takes `escapeHtml`, not
 * `pr()`; the empty form carries its own class so an unset field reads as unset
 * rather than as a stored blank.
 */
export function txtf(o = {}) {
  if (!o.action) return '';
  const value = o.value == null ? '' : String(o.value);
  return `<input class="sn-txtf${value === '' ? ' sn-empty' : ''}" type="text"`
    + attr('value', value)
    + attr('placeholder', o.placeholder)
    + attr('data-action', o.action)
    + attr('data-key', o.key)
    + attr('aria-label', o.ariaLabel || o.label)
    + (o.disabled ? ' disabled' : '')
    + '>';
}
