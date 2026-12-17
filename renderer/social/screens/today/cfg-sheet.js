// screens/today/cfg-sheet.js — the ONE configuration surface (U-20, M4/M5 ·
// register W1c B9 · Apple bar #7 "bespoke settings components = 0").
//
// PORTED FROM TODAY-REFINED.html:7418-7565 (`cfgHTML` / `positionCfg` /
// `syncCfg`).
//
// EVERY KNOB IN THE PRODUCT RENDERS FROM ITS DECLARED SCHEMA THROUGH THIS ONE
// PANEL. There is no per-template settings component and there must never be
// one — that is the difference between a board that stays coherent as templates
// are added and one that becomes twenty-six small dialogs.
//
// FOUR PROPERTIES THE ARTIFACT ARGUES FOR, PORTED AS THEY ARE DRAWN:
//   · EVERY LEGAL COMBINATION LOOKS DESIGNED. A combination that would not is
//     not legal: an option not allowed at the current size is NOT OFFERED at
//     all (A3), and an option the data cannot serve is shown DISABLED WITH ITS
//     REASON behind an ⓘ — never hidden, never faked. U-12's `chip()` refuses
//     to emit a disabled chip with no reason, so this is mechanical.
//   · IT IS A DIALOG. `role="dialog"`, focus moves in, Escape closes it and
//     returns focus to the ⚙ it came from, click-away closes it. It sits BELOW
//     the popover in z-order so a reason popover opened from inside it reads on
//     top. `aria-modal="false"` ON PURPOSE: the board behind it stays live and
//     readable while a knob is being changed, which is the whole point — the
//     widget re-renders under the sheet as you pick.
//   · IT NEVER COVERS ITS OWN WIDGET'S HEADER (B9). The old math anchored the
//     sheet at (⚙ bottom + 8px); the ⚙ sits at card top + 7px, so the sheet
//     landed on the widget's own title row EVERY TIME, on all twelve
//     configurable templates — you could not see what you were editing while
//     you edited it. The fix is to anchor against the CARD, try real placements
//     in order (right → left → below → over), and take the first that fits the
//     viewport AND leaves `.whead` uncovered.
//   · IT FOLLOWS ITS WIDGET ON SCROLL rather than closing (`syncCfg`). Unlike
//     the ⓘ popover, which closes when its anchor moves — a sheet you are
//     mid-edit in is not a peek.
//
// No `await`, no `window.api`, no wall clock. `positionCfg`/`syncCfg` read the
// DOM by necessity; everything above them is a pure string.

import { escapeHtml } from '../../lib.js';
import { sizeName } from './widget-copy.js';
import { chip, chipRow } from '../../components/chips.js';
import {
  getWidget, knobOptions, defStr, titleOfItem,
} from './board.js';

/**
 * cfgHTML(item) → the sheet's body.
 *
 * One register of knob labels, one Done affordance, one consistent width — all
 * three are B9 requirements and all three fall out of there being exactly one
 * builder.
 */
/**
 * ── B118 (POLISH ITER-1, L08) · THE LONG TAIL IS A DISCLOSURE, NOT A SCROLLER
 *
 * MEASURED: the Accounts row held fourteen chips in a `.cfgc` whose clientHeight
 * was 186 against a scrollHeight of 403 — a second scroller nested inside the
 * sheet's own, with more than half its options below the fold and no affordance
 * saying so. §7 asks for "progressive disclosure over flat sprawl", and a
 * nested scrollbar is the opposite: it is sprawl with a lid on it.
 *
 * The row now shows a stable window and names the rest: "+7 more accounts",
 * which expands IN PLACE. Two properties make the window stable, and both
 * matter more than they look —
 *   · every SELECTED option is always in the window, so no state is ever
 *     hidden behind the disclosure;
 *   · the window is frozen when the sheet OPENS (`cfgKeepFor`), so toggling a
 *     chip cannot make a chip elsewhere in the row appear or vanish. A control
 *     row that reflows under the pointer is the reason this rule exists.
 */
export const CFG_WINDOW = Object.freeze({ threshold: 9, keep: 6 });

/** The visible slice of one knob's options while the row is collapsed. */
function windowOf(opts, keepList) {
  const keep = Array.isArray(keepList) ? keepList.map(String) : [];
  const out = [];
  for (const o of opts) {
    if (o.all || keep.indexOf(String(o.v)) >= 0) out.push(o);
    else if (out.length < CFG_WINDOW.keep) out.push(o);
  }
  return out;
}

/**
 * cfgKeepFor(item) → { knobKey: [values] } — the frozen window, computed once
 * per open by the runtime and handed back into `cfgHTML`. Pure.
 */
export function cfgKeepFor(item) {
  const def = getWidget(item && item.tpl);
  if (!def) return {};
  const out = {};
  for (const knob of (def.cfgSchema || [])) {
    const opts = knobOptions(def, knob, item);
    if (opts.length < CFG_WINDOW.threshold) continue;
    const cur = item.cfg[knob.key];
    const sel = Array.isArray(cur) ? cur.map(String) : (cur == null ? [] : [String(cur)]);
    const first = opts.filter((o) => !o.all).slice(0, CFG_WINDOW.keep).map((o) => String(o.v));
    out[knob.key] = first.concat(sel.filter((v) => first.indexOf(v) < 0));
  }
  return out;
}

export function cfgHTML(item, view = {}) {
  const def = getWidget(item.tpl);
  if (!def) return '';
  const expand = (view && view.expand) || {};
  const keepAll = (view && view.keep) || {};

  const rows = (def.cfgSchema || []).map((knob) => {
    const all = knobOptions(def, knob, item);
    const collapsed = all.length >= CFG_WINDOW.threshold && expand[knob.key] !== true;
    const opts = collapsed ? windowOf(all, keepAll[knob.key]) : all;
    const hidden = all.length - opts.length;
    const cur = item.cfg[knob.key];
    const isMulti = knob.kind === 'multi';
    const legal = all.filter((o) => !o.all && !o.disabled);
    const allOn = isMulti && legal.length > 0
      && legal.every((o) => (cur || []).indexOf(o.v) >= 0);

    const chips = opts.map((o) => {
      const on = isMulti ? (o.all ? allOn : (cur || []).indexOf(o.v) >= 0) : cur === o.v;
      // A DISABLED OPTION ALWAYS CARRIES ITS OWN REASON. `chip()` refuses to
      // emit one without it, so a template that forgets a reason loses the
      // chip rather than shipping a greyed, silent control.
      return chip({
        variant: 'select',
        label: (o.pre || '') + String(o.lbl == null ? o.v : o.lbl),
        on,
        disabled: o.disabled === true,
        // A104 — THE REASON LIVES BEHIND THE ⓘ, NOT ON THE CHIP.
        // `chips.js` prints a `text` reason as a VISIBLE inline note inside the
        // pill, and `.chp` is `white-space: nowrap`, so a one-sentence reason
        // made a single chip 933px wide inside a 342px sheet: flex-wrap could
        // not break it, the declared `overflow-y` on `.cfgc` computed
        // `overflow-x: auto`, and four knob rows became horizontally-scrolling
        // strips of clipped mono with 17 of 25 chips past the sheet's edge.
        //
        // The contract draws a disabled option as label + ⓘ and nothing else
        // (TODAY-REFINED.html:7425-7432), and styles/11-chips.css:97-99 states
        // the same rule in the port's own words: "SHOWN, greyed, dashed, and
        // carries its reason behind an ⓘ". Passing only `pop` gets exactly
        // that. The reason is NOT lost and is not weakened: `pop-keys.js`'s
        // `cfgwhy:` builder resolves it from the option's OWN declared `why`
        // (it never read this `text`), so the ⓘ still prints the full sentence,
        // keyboard-reachable, in the popover.
        reason: o.disabled
          ? { pop: 'cfgwhy:' + item.iid + ':' + knob.key + ':' + o.v }
          : undefined,
        action: o.disabled ? undefined : 'cfgset',
        data: o.disabled ? undefined : { wid: item.iid, k: knob.key, v: o.v },
      });
    });

    // The disclosure. It NAMES what it is hiding and how many — a bare "…"
    // would be the same hidden tail with better manners.
    const noun = String(defStr(knob.label, item.cfg, item)).split('·')[0].trim().toLowerCase();
    const more = hidden > 0
      ? '<button class="cfgmore" type="button" data-action="cfgmore" '
        + 'data-wid="' + escapeHtml(item.iid) + '" data-k="' + escapeHtml(knob.key) + '" '
        + 'aria-expanded="false">+' + hidden + ' more ' + escapeHtml(noun) + '</button>'
      : (collapsed === false && all.length >= CFG_WINDOW.threshold
        ? '<button class="cfgmore" type="button" data-action="cfgmore" '
          + 'data-wid="' + escapeHtml(item.iid) + '" data-k="' + escapeHtml(knob.key) + '" '
          + 'aria-expanded="true">Show fewer</button>'
        : '');

    // `knob.label` may be a string or a function of (cfg, item) — a row whose
    // label reports its own selection count needs the function form.
    // `data-knob` is the hook the stylesheet needs to set a row's own register
    // (B118: an account row's proper nouns are Hanken sentence case, not the
    // mono uppercase stamp register the enum rows use).
    return '<div class="cfgrow" data-knob="' + escapeHtml(knob.key) + '"'
      + (isMulti ? ' data-multi="1"' : '') + '>'
      + '<div class="cfgl kicker">' + escapeHtml(defStr(knob.label, item.cfg, item)) + '</div>'
      + '<div class="cfgc">' + chipRow(chips.concat(more ? [more] : []), { role: 'group' }) + '</div>'
      + '</div>';
  }).join('');

  return '<div class="cfghead">'
      + '<div class="cfgt">' + escapeHtml(titleOfItem(item)) + '</div>'
      // optimize-16 · U14: the size by NAME (Small / Medium / Large …), not "2X1".
      + '<div class="cfgk">' + escapeHtml(sizeName(item.size, true)) + '</div>'
      + '</div>'
    + rows
    + '<div class="cfgnote">Every change applies straight away and is saved with the board. '
      + 'A greyed chip is an option this data cannot honestly serve — its ⓘ says why.</div>';
  // NO DONE BUTTON, and that is the artifact (`#cfg` carries `.cfghead`,
  // `.cfgrow`s and `.cfgnote`, and nothing else). Every change applies straight
  // away, so there is nothing to confirm; Escape and click-away close it, and
  // Escape returns focus to the ⚙ it came from. The "consistent Done
  // affordance" B9 asks for is the DOCK's, which is the surface edit mode is
  // actually left from.
}

/**
 * placeCfg(cardRect, headRect, sheet, viewport) → { x, y }
 *
 * The B9 placement algorithm as a PURE function of four rectangles, so it can
 * be reasoned about and tested without a browser. `positionCfg` below is the
 * thin DOM wrapper that measures and applies it.
 *
 * Order: beside-right → beside-left → under → over. First candidate that is
 * fully in view AND leaves the widget's own `.whead` uncovered wins. When
 * nothing fits outright, each candidate is CLAMPED into the viewport and
 * re-checked; a clamped candidate that still covers the header is skipped in
 * favour of one that does not, because SEEING THE WIDGET IS THE POINT. Only
 * when a viewport is too small to hold both does the sheet sit under the card
 * and clamp — it is scrollable in its own right and the card is still
 * reachable.
 */
export function placeCfg(cr, hr, sheet, vp) {
  const M = 12;
  const G = 10;
  const w = sheet.w;
  const h = sheet.h;
  const VW = vp.w;
  const VH = vp.h;
  const head = hr || cr;

  const clampX = (x) => Math.max(M, Math.min(x, VW - M - w));
  const clampY = (y) => Math.max(M, Math.min(y, VH - M - h));
  const covers = (x, y) => !(x + w <= head.left || x >= head.right || y + h <= head.top || y >= head.bottom);
  const inView = (x, y) => x >= M && y >= M && x + w <= VW - M && y + h <= VH - M;

  const cands = [
    { x: cr.right + G, y: cr.top }, // beside, to the right
    { x: cr.left - G - w, y: cr.top }, // beside, to the left
    { x: cr.right - w, y: cr.bottom + G }, // under the whole card
    { x: cr.left, y: cr.bottom + G },
    { x: cr.right - w, y: cr.top - G - h }, // over the whole card
    { x: cr.left, y: cr.top - G - h },
  ];

  for (const c of cands) if (inView(c.x, c.y) && !covers(c.x, c.y)) return { x: c.x, y: c.y };
  for (const c of cands) {
    const x = clampX(c.x);
    const y = clampY(c.y);
    if (!covers(x, y)) return { x, y };
  }
  return { x: clampX(cr.right - w), y: clampY(cr.bottom + G) };
}

/**
 * positionCfg(sheetEl, triggerEl) — measure, place, apply.
 *
 * ── B108 (POLISH ITER-1, L08) · THE SHEET IS CAPPED BEFORE IT IS PLACED ────
 *
 * MEASURED at 1440×900: the sheet landed at y=314 with a height of 650 → bottom
 * 964, i.e. 64px of it (the Presentation row's divider and the footnote under
 * it) drawn below the window edge. §3: "nothing critical at the window bottom
 * edge; no dead bands."
 *
 * `placeCfg` was already written to clamp — the bug was that it was handed a
 * height NO PLACEMENT COULD SATISFY, so every candidate failed `inView`, and a
 * clamped candidate for a 650px sheet in an 876px band is still an overflowing
 * sheet. The height is therefore CONSTRAINED first (`max-height`, with the
 * sheet's own `overflow-y` taking the remainder as its single internal
 * scroller) and the placement runs against the height it will actually have.
 * The final clamp is belt and braces: it is the assertion that the sheet is on
 * screen, and it costs two comparisons.
 */
export function positionCfg(el, trigger) {
  if (!el || !trigger || typeof trigger.closest !== 'function') return;
  const M = 12;
  const VW = globalThis.innerWidth || 0;
  const VH = globalThis.innerHeight || 0;
  const card = trigger.closest('.wcard') || trigger;
  const cr = card.getBoundingClientRect();
  const headEl = card.querySelector ? card.querySelector('.whead') : null;
  const hr = headEl ? headEl.getBoundingClientRect() : cr;
  el.style.left = '0px';
  el.style.top = '0px';
  if (VH) el.style.maxHeight = Math.max(220, VH - 2 * M) + 'px';
  const w = el.offsetWidth;
  const h = VH ? Math.min(el.offsetHeight, Math.max(220, VH - 2 * M)) : el.offsetHeight;
  const pick = placeCfg(cr, hr, { w, h }, { w: VW, h: VH });
  const x = VW ? Math.max(M, Math.min(pick.x, VW - M - w)) : pick.x;
  const y = VH ? Math.max(M, Math.min(pick.y, VH - M - h)) : pick.y;
  el.style.left = Math.round(x) + 'px';
  el.style.top = Math.round(y) + 'px';
  placeCfgBeak(el, trigger, Math.round(x), Math.round(y), w, h);
}

/**
 * ── B101-anchor (POLISH ITER-1, L13) · THE SHEET POINTS AT ITS ⚙ ───────────
 *
 * DESIGN-STANDARD §1.4: a transient surface "anchors to and points at its
 * trigger". MEASURED before: the sheet opened at {581,314,342×650} while its ⚙
 * sat at {435,281,26×26} — no caret, no visible relationship, and on a board of
 * fourteen near-identical cards nothing said which widget was being configured.
 *
 * The placement `positionCfg` has just chosen already contains the answer: the
 * side of the sheet that FACES the card is the side the beak goes on, and the
 * point it aims at is the ⚙ itself. Only the caret is added here — B101's
 * scroll-preservation half is L08's and is untouched.
 *
 * The beak is a `<body>` sibling rather than a pseudo-element because `#cfg`
 * carries `overflow-y: auto` (B108's single internal scroller), and any
 * `overflow` other than `visible` clips a protruding pseudo on both axes. It is
 * `aria-hidden` and pointer-inert: it is a drawn relationship, never a control.
 */
function placeCfgBeak(el, trigger, x, y, w, h) {
  const d = el.ownerDocument;
  if (!d || !d.body) return;
  let beak = d.getElementById('cfgbeak');
  if (!beak) {
    beak = d.createElement('div');
    beak.id = 'cfgbeak';
    beak.setAttribute('aria-hidden', 'true');
    d.body.appendChild(beak);
  }
  watchCfgRemoval(d);
  const t = trigger.getBoundingClientRect();
  const tx = t.left + t.width / 2;
  const ty = t.top + t.height / 2;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
  let side;
  if (tx <= x) side = 'left';
  else if (tx >= x + w) side = 'right';
  else if (ty <= y) side = 'up';
  else if (ty >= y + h) side = 'down';
  else { beak.hidden = true; return; }
  beak.hidden = false;
  beak.setAttribute('data-beak', side);
  if (side === 'left' || side === 'right') {
    beak.style.left = (side === 'left' ? x - 7 : x + w) + 'px';
    beak.style.top = Math.round(clamp(ty - 7, y + 10, y + h - 24)) + 'px';
  } else {
    beak.style.top = (side === 'up' ? y - 7 : y + h) + 'px';
    beak.style.left = Math.round(clamp(tx - 7, x + 10, x + w - 24)) + 'px';
  }
}

/**
 * ── B101-anchor REGRESSION (fix pass) · THE BEAK CANNOT OUTLIVE ITS SHEET ───
 *
 * `#cfgbeak` is a `<body>` sibling, so it has a lifetime of its own, and every
 * close path in `handlers.js` runs through `closeCfg()` → `hideCfgBeak()` —
 * except one. ROUTING AWAY with the sheet open replaces `#app.innerHTML`
 * wholesale, which removes `#cfg` from the document without any close path
 * firing at all; the beak stayed painted over the next screen (measured
 * `hidden:false, display:block` at (540,443) over Music's streams chart).
 *
 * 96-glass.css makes the leak structurally invisible with a `:has()` rule, and
 * this observer keeps the DOM state honest as well as the paint. It is armed
 * only while a beak is actually placed and disconnects itself the moment the
 * beak is retired, so the board's ordinary re-renders are not observed at all.
 */
let _cfgObserver = null;

/**
 * ── B101 fix pass 2 · THE SHEET CANNOT OUTLIVE ITS BOARD EITHER ────────────
 *
 * The sheet is now a `<body>` sibling too (handlers.js `cfgEl`), so the thing
 * that used to retire it on a route change — `#app.innerHTML` being replaced
 * out from under it — no longer touches it. The watched invariant therefore
 * moves from "#cfg is in the document" to "#sa-board is": the sheet and its
 * caret are visible IF AND ONLY IF the board they configure is mounted.
 */
function watchCfgRemoval(d) {
  if (_cfgObserver || !d || !d.body || typeof MutationObserver !== 'function') return;
  _cfgObserver = new MutationObserver(() => {
    if (d.getElementById('sa-board')) return;
    const sheet = d.getElementById('cfg');
    if (sheet) { sheet.classList.remove('on'); sheet.hidden = true; sheet.innerHTML = ''; }
    hideCfgBeak(d);
  });
  _cfgObserver.observe(d.body, { childList: true, subtree: true });
}

/** Hide the caret when the sheet closes. Called from the screen's closeCfg. */
export function hideCfgBeak(d) {
  const doc = d || (typeof document !== 'undefined' ? document : null);
  if (_cfgObserver) { _cfgObserver.disconnect(); _cfgObserver = null; }
  const beak = doc && doc.getElementById ? doc.getElementById('cfgbeak') : null;
  if (beak) beak.hidden = true;
}

/**
 * cfgAnchorState(triggerEl, scrollerEl) → 'gone' | 'offscreen' | 'ok'
 *
 * Scroll and resize MOVE the sheet, they do not dismiss it. It only leaves when
 * its ANCHOR leaves — either removed from the board (`gone`), or scrolled out
 * of the canvas entirely (`offscreen`).
 */
export function cfgAnchorState(trigger, scroller) {
  if (!trigger) return 'gone';
  if (!scroller || typeof scroller.getBoundingClientRect !== 'function') return 'ok';
  const r = trigger.getBoundingClientRect();
  const m = scroller.getBoundingClientRect();
  if (r.bottom < m.top - 4 || r.top > m.bottom + 4) return 'offscreen';
  return 'ok';
}
