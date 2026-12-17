// core/undo-stack.js — F6, one undo stack for the renderer (1.9 Plan B,
// Task 13; docs/PLAN-1.9.md F6).
//
// Every change a person can take back pushes one entry here:
//
//   const id = pushUndo({ label, undo, valid, ttlMs });
//   undoToast(label, id);              // core/toast.js: the 10 s Undo toast
//
//   label   plain words naming the change ("Merged 3 uploads into one post.")
//   undo    async () => true or { ok: true } (the adapters' shape) when the
//           change was taken back; anything else (false, { ok: false }, a
//           throw) means nothing changed. A refusal may say why in plain
//           words: { ok: false, reason: 'Not undone: …' }.
//   valid   () => boolean, optional. Asked when the entry is met; false drops it
//           unrun (Content: the same artist is still active).
//   ttlMs   optional time limit. Without one an entry lives until it is used,
//           found invalid, or pushed out by the 20-entry cap.
//
// undoLast() looks at the NEWEST entry only (1.9 Plan D Task 17, third
// pass): ⌘Z never skips to an older change. When the newest entry is past its
// time limit or no longer valid, it is dropped, nothing runs, and one info
// toast says so ("That change can’t be undone any more. Nothing changed.");
// the next press reaches the next entry by the same rule. An undo that fails
// shows one error toast: the entry's own `reason` when it gives one, else
// "Couldn’t undo. Nothing changed." This is the one place refusal words
// appear (decision 51): a caller never toasts its own undo refusal. The entry
// is gone either way: never half done, never retried silently. With nothing
// to undo it returns null and shows nothing. The entry's own undo() says
// what it did on success. undoLast({ id }) (the toast's own Undo, the
// 'undo-last' button with data-undo-id) names its entry: dead entries above
// it are dropped and it runs only while it is the newest live one.
//
// ⌘Z (ruling R7): handleUndoKey(event) is the one rule, called by app.js
// _globalKeydown after the confirm dialog and the palette. In a text field
// (input that takes text, textarea, select, contenteditable) it does nothing:
// the browser's own text undo runs. While a modal layer below the confirm's
// rank is open (a sheet, a dialog, Peek, the Customizer, the history import
// sheet, the Journal covering the page below 900 px, and any open
// aria-modal="true" dialog in the page: focus-layers.js hasModalLayer) it
// does nothing either: an undo behind an open sheet would
// change what the person cannot see (decision 52). Anywhere else, when the
// stack holds any entry, it prevents the default and runs undoLast(), so a
// dead newest entry gets its line rather than a silent no-op. ⌘⇧Z is never
// taken. menuUndo() is the Edit menu's separate "Undo Last Change" item (the
// menu sends the command; the renderer listener is app.js): the stack,
// whatever has focus, under the same modal rule. Text undo stays the menu's
// stock Undo item, native in every window. The toast's own Undo button is a
// visible, deliberate press and is not gated by a modal layer.
//
// One undo at a time (Plan D Task 17 fix wave): while an entry's undo() is
// running, undoLast() (with or without an id, so the toast's button too)
// returns null at once, and ⌘Z takes the key and runs nothing; a held ⌘Z
// (event.repeat) runs nothing either. So a slow undo that is then refused can
// never let a second press reach the older change below it.
//
// Runs nothing at import.

// toast.js imports this module back: safe because each only calls the
// other's functions at call time. Nothing here may be called at import.
import { showToast } from './toast.js';
import { hasModalLayer } from './focus-layers.js';

export const MAX_UNDO = 20;

const FAILED = 'Couldn’t undo. Nothing changed.';
const DEAD = 'That change can’t be undone any more. Nothing changed.';
const NEWER = 'Undo the newer change first.';

let _entries = []; // oldest first, newest last
let _seq = 0;
let _busy = false; // an entry's undo() is running: one undo at a time

function _live(entry, now) {
  if (entry.expiresAt != null && now > entry.expiresAt) return false;
  if (typeof entry.valid !== 'function') return true;
  try {
    return entry.valid() === true;
  } catch (err) {
    console.error('[undo] valid check failed', err);
    return false;
  }
}

/**
 * pushUndo({ label, undo, valid, ttlMs }) -> id
 * Throws a TypeError when `undo` is not a function (a coding error).
 */
export function pushUndo({ label, undo, valid, ttlMs } = {}) {
  if (typeof undo !== 'function') throw new TypeError('pushUndo: undo must be a function');
  _seq += 1;
  const ttl = Number(ttlMs);
  _entries.push({
    id: _seq,
    label: label == null ? '' : String(label),
    undo,
    valid: typeof valid === 'function' ? valid : null,
    expiresAt: Number.isFinite(ttl) && ttl > 0 ? Date.now() + ttl : null,
  });
  while (_entries.length > MAX_UNDO) _entries.shift();
  return _seq;
}

/** canUndo() -> true when the NEWEST entry is still valid and inside its time limit (what ⌘Z would run). */
export function canUndo() {
  if (!_entries.length) return false;
  return _live(_entries[_entries.length - 1], Date.now());
}

/** clearUndo() — drop every entry. */
export function clearUndo() {
  _entries = [];
}

// An undo is done when it resolves true or { ok: true }; anything else is not.
function _done(r) {
  return r === true || (!!r && typeof r === 'object' && r.ok === true);
}

// A refusal's own words: a non-empty string `reason`, else none.
function _reason(r) {
  if (!r || typeof r !== 'object' || typeof r.reason !== 'string') return null;
  return r.reason.trim() ? r.reason : null;
}

/**
 * undoLast({ id }?) -> Promise<{ ok, label, reason } | null>
 * Without `id`: the newest entry only. A dead one (past its time limit or no
 * longer valid) is dropped unrun and one info toast says so; the return is
 * { ok: false, label, reason: <that line> }. With `id`: runs that entry only
 * while it is the newest live one (dead entries above it are dropped): when a
 * newer change sits above it, nothing runs and an info toast says to undo the
 * newer change first; when it is already gone, nothing runs and nothing
 * shows. A refused or failed undo shows one error toast (its `reason`, or the
 * default line) and returns { ok: false, label, reason } (`reason` null when
 * the entry gave none); a done one returns { ok: true, label, reason: null }.
 */
export async function undoLast({ id } = {}) {
  if (_busy) return null; // the running undo settles first; nothing older runs meanwhile
  const now = Date.now();
  if (id != null) {
    while (_entries.length && !_live(_entries[_entries.length - 1], now)) _entries.pop();
  }
  if (!_entries.length) return null;
  const top = _entries[_entries.length - 1];
  if (id == null && !_live(top, now)) {
    _entries.pop();
    showToast('info', DEAD);
    return { ok: false, label: top.label, reason: DEAD };
  }
  if (id != null && top.id !== id) {
    if (_entries.some((e) => e.id === id)) showToast('info', NEWER);
    return null;
  }
  _entries.pop();
  _busy = true;
  let ok = false;
  let reason = null;
  try {
    const r = await top.undo();
    ok = _done(r);
    if (!ok) reason = _reason(r);
  } catch (err) {
    console.error('[undo] undo failed', err);
    ok = false;
  } finally {
    _busy = false;
  }
  if (!ok) showToast('error', reason || FAILED);
  return { ok, label: top.label, reason };
}

// Inputs whose own undo is the browser's: anything that takes typed text.
const NO_TEXT_INPUTS = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);

/** isTextField(el) -> true for a field with its own text undo. */
export function isTextField(el) {
  if (!el) return false;
  if (el.isContentEditable === true) return true;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag !== 'INPUT') return false;
  return !NO_TEXT_INPUTS.has(String(el.type || 'text').toLowerCase());
}

const _doc = (doc) => doc || (typeof document !== 'undefined' ? document : null);

/**
 * handleUndoKey(event, { doc }?) -> boolean
 * True when it took the key (prevented the default and ran undoLast()).
 * Takes nothing in a text field, behind an open modal layer, or with an
 * empty stack.
 */
export function handleUndoKey(event, { doc } = {}) {
  if (!event || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return false;
  if (String(event.key).toLowerCase() !== 'z') return false; // Caps Lock gives 'Z'
  const d = _doc(doc);
  if (isTextField(event.target) || isTextField(d && d.activeElement)) return false;
  if (hasModalLayer()) return false;
  if (!_entries.length) return false;
  if (event.repeat || _busy) {
    // A held key, or a press while the last undo is still running: taken
    // (so the menu does not get it) and nothing runs. Each undo is one
    // press the person sees the result of.
    if (typeof event.preventDefault === 'function') event.preventDefault();
    return true;
  }
  if (typeof event.preventDefault === 'function') event.preventDefault();
  undoLast().catch((err) => console.error('[undo] undo failed', err));
  return true;
}

/**
 * menuUndo() -> Promise<{ ok, label, reason } | null>
 * The Edit menu's "Undo Last Change" item: the stack, whatever has focus,
 * except behind an open modal layer (then null, nothing runs or shows).
 * (Typed text is undone by the menu's stock Undo, never through here.)
 */
export function menuUndo() {
  if (hasModalLayer()) return Promise.resolve(null);
  return undoLast();
}
