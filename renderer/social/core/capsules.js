// core/capsules.js — the running jobs the top bar shows as live capsules
// (1.9 Plan B, Task 16; the look is K21, components/kit/capsule.js).
//
//   setCapsule(id, model) -> boolean      model: { kind, ring, title, detail, action, done }
//   clearCapsule(id, { done, title }) -> boolean
//   capsulesNow() -> model[]              (copies, in order; the first two are shown)
//   toggleCapsule(id, { opener }) -> boolean
//   mountCapsules(slotEl) -> boolean      (the slot layout/shell.js draws, #capslot)
//   CAPSULE_DONE_MS = 2000, CAPSULES_SHOWN = 2, __resetCapsulesForTest()
//
// NOTHING DRIVES IT YET. This task builds the slot and the API; capture
// (Plan C) and sync (Plan A) call setCapsule later. renderShell still
// discards its `activity` prop.
//
// THE LIST. Module state, in the order jobs were first set. Setting an id
// that is there updates it in place (it keeps its place, its open state and
// its node); a new id goes to the back. At most two are shown; a third
// waits and takes the first free place when one leaves. clearCapsule(id)
// removes at once; clearCapsule(id, { done: true, title }) marks it done (the
// tick), its title becoming the done words (`title`, e.g. "Exported"; without
// one, "<title>, done"), and removes it CAPSULE_DONE_MS later. Setting the
// same id again before then cancels that removal.
//
// FOCUS. A capsule that leaves while focus is inside it (its face or its
// panel's button) hands focus on: to the shown capsule that takes its place
// (or the one before it), and with none left to the first focusable control
// after the slot in the top bar (the utility group). Focus anywhere else is
// left alone.
//
// PAINTING. Nothing is drawn at import. mountCapsules(slot) names the slot
// (a `.kit-capsules` element; anything else is refused and nothing is
// written) and paints into it; every change paints again. Painting PATCHES
// in place: a capsule that stays keeps its node, its ring's arc moves by
// its `--ring-p` (the K9 transition), its digits roll with K13's rollTo, and
// a value that did not change writes nothing. New capsules are built from
// the kit markup with core/markup-nodes.js (no innerHTML), so their first
// paint never rolls. Nodes are moved only when the order really changed
// (moving a node cancels its transitions). Collections are snapshotted
// before nodes are removed.
//
// ACROSS A RE-RENDER. The slot is a Stable Island (core/islands.js; kind
// 'capsules', a constant hash): app.js's region commit detaches the live
// slot before it rewrites the chrome and puts the same node back after, and
// the chrome navigation patch never touches it, so a re-render does not
// restart a ring or a roll. onAdopt names the node the shell ended with: the
// same node (nothing to do), or a fresh one (painted from the list). A slot
// that has left the document is swapped for #capslot when one is there.
// Caveat: a full chrome write detaches and re-attaches the slot, which ends
// a roll or an arc move that was mid-flight at its final value (it does not
// restart it). Navigation takes the patch path and does not detach.
//
// WHAT IT SAYS (R114). The slot is a named group (role="group", "Running
// jobs"), not a live region. Its one visually hidden child
// `.kit-capsules__live` (role="status", aria-live="polite"; layout/shell.js
// draws it, mountCapsules adds it to a slot without one) is the only live
// region, and the capsule buttons are outside it. A paint writes it once
// when a shown capsule enters ("Capturing started") or is done ("Exported"),
// and never on a tick or a new title. Two entering in one paint are JOINED
// into one write ("Capturing started. Syncing started."): two writes in one
// task would leave only the second for the screen reader to read. The line
// has no digits; the face's aria-label carries the current count.
//
// OPEN. toggleCapsule (the `capsule-toggle` action: a press, or Enter or
// Space on the face, a real button) opens one capsule at a time and puts it
// on the focus stack as a NON-modal layer (pushLayer, modal: false): Escape
// closes it and focus goes back to its face; Tab moves on and is not held.
// No keydown listener here: the stack's one listener does the keys.
// Pressing the face again closes it.

import { liveCapsule, capsuleLabel, capsuleTip, capsuleSay, capsuleSayKey, capsuleTick, capsuleStill, CAPSULE_KINDS, CAPSULE_TOGGLE_ACTION } from '../components/kit/capsule.js';
import { progressArc, progressParts } from '../components/kit/progress.js';
import { rollTo } from '../components/kit/roll.js';
import { fmtCount } from '../lib/passport-format.js';
import { nodesFromMarkup } from './markup-nodes.js';
import { pushLayer, popLayer, hasLayer } from './focus-layers.js';
import { registerActions } from './events.js';
import { registerIslandType } from './islands.js';

export const CAPSULE_DONE_MS = 2000;
export const CAPSULES_SHOWN = 2;
export const CAPSULE_SLOT_ID = 'capslot';
export const CAPSULE_ISLAND_KIND = 'capsules';
export const CAPSULE_LIVE_CLASS = 'kit-capsules__live';
export const CAPSULE_LIVE_HTML = '<span class="pp-vh kit-capsules__live" role="status" aria-live="polite"></span>';

let _list = [];
const _timers = new Map();
let _slot = null;
let _open = null; // { id, layer } while one capsule is open
const _moreKey = new WeakMap();
const _said = new Map(); // id -> the capsuleSayKey last spoken for it

const text = (v) => (v === null || v === undefined ? '' : String(v).trim());

function normRing(ring) {
  if (!ring || typeof ring !== 'object') return null;
  return { value: ring.value ?? null, total: ring.total ?? null };
}

function normAction(a) {
  if (!a || typeof a !== 'object' || !text(a.label) || !text(a.action)) return null;
  return { label: text(a.label), action: text(a.action), dataAttrs: a.dataAttrs && typeof a.dataAttrs === 'object' ? { ...a.dataAttrs } : undefined };
}

const copy = (m) => ({ ...m, ring: m.ring ? { ...m.ring } : null, action: m.action ? { ...m.action } : null });

/** capsulesNow() -> copies of every job, in order; the first CAPSULES_SHOWN are shown. */
export function capsulesNow() {
  return _list.map(copy);
}

function cancelTimer(id) {
  const t = _timers.get(id);
  if (t !== undefined) { clearTimeout(t); _timers.delete(id); }
}

/**
 * setCapsule(id, model) -> true when set. A model with no known kind is
 * refused (false): this runs on a live screen and never throws.
 */
export function setCapsule(id, model = {}) {
  const key = text(id);
  if (!key || !model || !CAPSULE_KINDS.includes(model.kind)) return false;
  cancelTimer(key);
  const next = {
    id: key,
    kind: model.kind,
    ring: normRing(model.ring),
    title: text(model.title) || 'Working',
    detail: text(model.detail),
    action: normAction(model.action),
    done: model.done === true,
  };
  const i = _list.findIndex((m) => m.id === key);
  if (i === -1) _list.push(next); else _list[i] = next;
  paint();
  return true;
}

function remove(key) {
  cancelTimer(key);
  const i = _list.findIndex((m) => m.id === key);
  if (i === -1) return false;
  _list.splice(i, 1);
  if (_open && _open.id === key) closeOpen({ restoreFocus: false });
  paint();
  return true;
}

/** clearCapsule(id, { done, title }) -> true when the id was there. See the header. */
export function clearCapsule(id, { done = false, title } = {}) {
  const key = text(id);
  const m = _list.find((x) => x.id === key);
  if (!m) return false;
  if (!done) return remove(key);
  cancelTimer(key);
  if (!m.done) {
    m.done = true;
    m.title = text(title) || `${m.title}, done`;
    paint();
  }
  _timers.set(key, setTimeout(() => { _timers.delete(key); remove(key); }, CAPSULE_DONE_MS));
  return true;
}

// ── the slot ────────────────────────────────────────────────────────────────

const isSlot = (el) => !!(el && typeof el.getAttribute === 'function' && el.classList && el.classList.contains('kit-capsules'));

function slotNow() {
  if (_slot && _slot.isConnected !== false) return _slot;
  const doc = _slot ? _slot.ownerDocument : (typeof document !== 'undefined' ? document : null);
  const found = doc && typeof doc.getElementById === 'function' ? doc.getElementById(CAPSULE_SLOT_ID) : null;
  if (isSlot(found) && found !== _slot) { _slot = found; return found; }
  return _slot;
}

/** mountCapsules(slotEl) -> false (and nothing written) unless it is a `.kit-capsules` slot. */
export function mountCapsules(slotEl) {
  if (!isSlot(slotEl)) return false;
  _slot = slotEl;
  liveOf(slotEl);
  paint();
  return true;
}

// The slot's one live node; added (last) to a slot drawn without one.
function liveOf(slot) {
  const found = [...slot.children].find((c) => c.classList && c.classList.contains(CAPSULE_LIVE_CLASS));
  if (found) return found;
  const [el] = nodesFromMarkup(CAPSULE_LIVE_HTML, slot.ownerDocument);
  if (el) slot.appendChild(el);
  return el || null;
}

const capsOf = (slot) => [...slot.children].filter((c) => c.getAttribute('data-capsule-id') !== null);

// ── painting ────────────────────────────────────────────────────────────────

const isOpen = (id) => !!(_open && _open.id === id);

function markupOf(m) {
  return liveCapsule({ ...m, open: isOpen(m.id) });
}

function moreKeyOf(m) {
  return JSON.stringify([m.kind, m.title, m.detail, m.action]);
}

function build(doc, m) {
  const [el] = nodesFromMarkup(markupOf(m), doc);
  if (el) _moreKey.set(el, moreKeyOf(m));
  return el;
}

function setChildren(host, html) {
  for (const c of [...host.childNodes]) host.removeChild(c);
  for (const n of nodesFromMarkup(html, host.ownerDocument)) host.appendChild(n);
}

function toggleClass(el, cls, on) {
  if (el.classList.contains(cls) !== on) el.classList.toggle(cls, on);
}

function setAttr(el, name, value) {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

function patchRing(el, m) {
  const host = el.querySelector('.kit-capsule__ring');
  if (!host) return;
  if (m.done) {
    if (!host.querySelector('.kit-capsule__tick')) setChildren(host, capsuleTick());
    return;
  }
  // No progress at all: the still kind icon, as liveCapsule draws it (1.9
  // Plan D Task 15), never a turning arc.
  if (m.ring == null) {
    const still = host.querySelector('.kit-capsule__still');
    if (!still || still.getAttribute('data-kind') !== m.kind) setChildren(host, capsuleStill(m.kind));
    return;
  }
  const svg = host.querySelector('.kit-ring__svg');
  if (!svg) { setChildren(host, progressArc(m.ring)); return; }
  const parts = progressParts(m.ring || {});
  const unknown = !m.ring || !parts.known;
  toggleClass(svg, 'is-unknown', unknown);
  toggleClass(svg, 'is-empty', !unknown && (parts.value === null || parts.p === 0));
  const arc = svg.querySelector('.kit-ring__arc');
  const want = String(unknown ? 25 : parts.p);
  if (arc && text(arc.style.getPropertyValue('--ring-p')) !== want) arc.style.setProperty('--ring-p', want);
}

function patchCount(el, m) {
  const host = el.querySelector('.kit-capsule__n');
  if (!host) return;
  const parts = progressParts(m.ring || {});
  const want = !m.done && m.ring && parts.value !== null;
  const roll = host.querySelector('.kit-roll');
  if (!want) {
    if (host.childNodes.length) setChildren(host, '');
    return;
  }
  const of = host.querySelector('.kit-capsule__of');
  if (!roll || !!of !== parts.known) {
    // The shape changed (no count before, or the total came or went): a
    // fresh first paint, no roll.
    const fresh = nodesFromMarkup(markupOf({ ...m, done: false }), el.ownerDocument)[0];
    const src = fresh ? fresh.querySelector('.kit-capsule__n') : null;
    for (const c of [...host.childNodes]) host.removeChild(c);
    if (src) for (const c of [...src.childNodes]) host.appendChild(c);
    return;
  }
  rollTo(roll, parts.value);
  if (of) {
    const ofText = `of ${fmtCount(parts.total)}`;
    if (of.textContent !== ofText) of.textContent = ofText;
  }
}

function patchMore(el, m) {
  const more = el.querySelector('.kit-capsule__more');
  if (!more) return;
  const key = moreKeyOf(m);
  if (_moreKey.get(el) !== key) {
    const fresh = nodesFromMarkup(markupOf(m), el.ownerDocument)[0];
    const src = fresh ? fresh.querySelector('.kit-capsule__more') : null;
    for (const c of [...more.childNodes]) more.removeChild(c);
    if (src) for (const c of [...src.childNodes]) more.appendChild(c);
    _moreKey.set(el, key);
  }
  const open = isOpen(m.id);
  if (more.hasAttribute('inert') === open) {
    if (open) more.removeAttribute('inert'); else more.setAttribute('inert', '');
  }
}

function patch(el, m) {
  for (const k of CAPSULE_KINDS) toggleClass(el, `kit-capsule--${k}`, k === m.kind);
  toggleClass(el, 'is-open', isOpen(m.id));
  toggleClass(el, 'is-done', m.done);
  const face = el.querySelector('.kit-capsule__face');
  if (face) {
    setAttr(face, 'aria-expanded', isOpen(m.id) ? 'true' : 'false');
    setAttr(face, 'aria-label', capsuleLabel(m));
    // The tip is the eye's only count below the ring rung (R129): it follows
    // the name on every tick and on done.
    setAttr(face, 'data-tip', capsuleTip(m));
  }
  patchRing(el, m);
  const title = el.querySelector('.kit-capsule__title');
  if (title && title.textContent !== m.title) title.textContent = m.title;
  patchCount(el, m);
  patchMore(el, m);
}

const FOCUSABLE = 'button, a, input, select, textarea, [tabindex]';
function canFocus(el) {
  if (!el || typeof el.focus !== 'function' || el.hasAttribute('disabled') || el.getAttribute('tabindex') === '-1') return false;
  if (el.tagName === 'A' && !el.hasAttribute('href')) return false;
  return true;
}

// The first focusable control after the slot in its row of the top bar.
function focusAfter(slot) {
  for (let node = slot; node && node.parentNode; node = node.parentNode) {
    const sibs = [...node.parentNode.children];
    for (const sib of sibs.slice(sibs.indexOf(node) + 1)) {
      if (sib.matches && sib.matches(FOCUSABLE) && canFocus(sib)) return sib;
      const inner = [...sib.querySelectorAll(FOCUSABLE)].find(canFocus);
      if (inner) return inner;
    }
    if (node.parentNode.matches && node.parentNode.matches('header')) break;
  }
  return null;
}

function paint() {
  const slot = slotNow();
  if (!slot) return;
  const doc = slot.ownerDocument;
  const active = doc ? doc.activeElement : null;
  const shown = _list.slice(0, CAPSULES_SHOWN);
  const ids = new Set(shown.map((m) => m.id));
  const old = capsOf(slot);
  const have = new Map();
  let lostAt = -1; // the index of a capsule that left with focus inside it
  old.forEach((el, i) => {
    const id = el.getAttribute('data-capsule-id');
    if (ids.has(id) && !have.has(id)) { have.set(id, el); return; }
    if (lostAt === -1 && active && el.contains(active)) lostAt = i;
    slot.removeChild(el);
  });
  const live = liveOf(slot);
  shown.forEach((m, i) => {
    let el = have.get(m.id);
    if (el) patch(el, m);
    else el = build(doc, m);
    if (!el) return;
    const at = capsOf(slot)[i] || live;
    if (at !== el) slot.insertBefore(el, at);
  });
  // The live line: once per capsule entering, once when it is done.
  const lines = [];
  for (const m of shown) {
    const key = capsuleSayKey(m);
    if (_said.get(m.id) !== key) { _said.set(m.id, key); lines.push(capsuleSay(m)); }
  }
  for (const id of [..._said.keys()]) if (!ids.has(id)) _said.delete(id);
  if (lines.length && live) live.textContent = lines.join('. ') + (lines.length > 1 ? '.' : '');
  // Focus that was inside a capsule that left goes on, never to the body.
  if (lostAt !== -1) {
    const now = capsOf(slot);
    const next = now[Math.min(lostAt, now.length - 1)];
    const face = next ? next.querySelector('.kit-capsule__face') : focusAfter(slot);
    if (face && typeof face.focus === 'function') face.focus();
  }
}

// ── open and close ──────────────────────────────────────────────────────────

function capsuleEl(id) {
  const slot = slotNow();
  if (!slot) return null;
  return capsOf(slot).find((el) => el.getAttribute('data-capsule-id') === id) || null;
}

function closeOpen({ restoreFocus = false } = {}) {
  if (!_open) return;
  const { layer } = _open;
  _open = null;
  if (layer != null && hasLayer(layer)) popLayer(layer, { restoreFocus });
}

/**
 * toggleCapsule(id, { opener }) -> true when it changed. Opens the capsule
 * (closing any other) as a non-modal layer, or closes it when it is open.
 */
export function toggleCapsule(id, { opener } = {}) {
  const key = text(id);
  if (!_list.slice(0, CAPSULES_SHOWN).some((m) => m.id === key)) return false;
  if (isOpen(key)) { closeOpen(); paint(); return true; }
  closeOpen();
  _open = { id: key, layer: null };
  paint();
  const el = capsuleEl(key);
  if (el) {
    const face = opener || el.querySelector('.kit-capsule__face');
    const layer = pushLayer({
      root: el,
      opener: face,
      modal: false,
      doc: el.ownerDocument,
      onClose: () => {
        // The stack removes the layer and returns focus to the face.
        if (_open && _open.id === key) _open = null;
        paint();
        return true;
      },
    });
    if (_open && _open.id === key) _open.layer = layer;
  }
  return true;
}

/** Test seam: no jobs, no timers, no slot, nothing open. */
export function __resetCapsulesForTest() {
  for (const t of _timers.values()) clearTimeout(t);
  _timers.clear();
  _list = [];
  _slot = null;
  _open = null;
  _said.clear();
}

// ── wiring (registrations only; nothing is drawn at import) ─────────────────

registerActions({
  [CAPSULE_TOGGLE_ACTION]: (target) => {
    const id = target && typeof target.getAttribute === 'function' ? target.getAttribute('data-capsule-id') : null;
    toggleCapsule(id, { opener: target });
  },
});

registerIslandType(CAPSULE_ISLAND_KIND, {
  onAdopt: (el) => { mountCapsules(el); },
});
