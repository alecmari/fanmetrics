// screens/music/undo-entry.js — 1.9 Plan D, Releases Task 10: how this
// screen puts a change on the ONE shared undo stack (core/undo-stack.js) with
// the kit's Undo toast (core/toast.js undoToast), the same two calls Content's
// regroup and the Reports pin make. There is no second undo here: ⌘Z, the
// Edit menu's "Undo Last Change" and the toast's own Undo all reach the entry
// through the stack, under the stack's rules (nothing behind an open modal
// layer or aria-modal dialog, one undo at a time, a refusal said once by the
// stack and then spent).
//
// Every entry carries the artist it was made for. Its undo acts on that
// artist's id, captured when the change was made, never on whoever is chosen
// when ⌘Z is pressed. It stays valid only while that artist is the ACTIVE
// artist (R10 I3: ⌘Z takes back what the person sees, never a change to an
// artist off screen) and still in the workspace and, for a change to owner
// data, while this Mac may still write it (a reader Mac gets no undo for a
// write it cannot make). It lives as long as its Undo toast (UNDO_TOAST_MS,
// R10 I1/I2). Otherwise the stack drops it unrun with its one plain line.
import { pushUndo } from '../../core/undo-stack.js';
import { showToast, undoToast, UNDO_TOAST_MS } from '../../core/toast.js';
import { canWriteOwnerData } from '../../state/collect-role.js';
import { addPin, removePin, listPins } from '../../adapters/pins-adapter.js';

/** artistStillHere(ctx, accountId) -> true while that artist is in the workspace. */
export function artistStillHere(ctx, accountId) {
  const list = ctx && ctx.workspace && Array.isArray(ctx.workspace.artists) ? ctx.workspace.artists : null;
  if (!list || accountId == null || accountId === '') return false;
  const id = String(accountId);
  return list.some((a) => a && a.id != null && String(a.id) === id);
}

/** artistOnScreen(ctx, accountId) -> true while that artist is the active artist, still in the workspace. */
export function artistOnScreen(ctx, accountId) {
  if (!ctx || ctx.activeArtistId == null || String(ctx.activeArtistId) !== String(accountId)) return false;
  return artistStillHere(ctx, accountId);
}

// RELEASES WB I-2: a change on this screen that pushes no entry of its own
// (an ungroup, a cover change, a deleted release) ends every older entry, the
// way Content's _regroupEpoch does: ⌘Z never reaches past a change it cannot
// take back to an older one ("⌘Z never skips to an older change",
// core/undo-stack.js). Kept in memory only.
let _epoch = 0;

/** changedWithoutUndo() — a change with no undo was made: older entries end. */
export function changedWithoutUndo() {
  _epoch += 1;
}

/**
 * pushMusicUndo(ctx, { accountId, label, toast, ownerData, undo }) -> entry id
 * `undo(accountId)` resolves true / { ok: true } when the change was taken
 * back, else false or { ok: false, reason }; it never toasts its own refusal.
 */
export function pushMusicUndo(ctx, { accountId, label, toast = null, ownerData = false, undo }) {
  const acc = String(accountId);
  const epoch = _epoch;
  const id = pushUndo({
    label,
    ttlMs: UNDO_TOAST_MS,
    valid: () => _epoch === epoch && artistOnScreen(ctx, acc) && (!ownerData || canWriteOwnerData(ctx)),
    undo: () => undo(acc),
  });
  undoToast(toast || label, id);
  return id;
}

// ── Pin to Today (catalog head, release page): a per-Mac bookmark ──────────

/** A new pin's undo: take that one pin off Today. */
export function pushPinAddedUndo(ctx, pin, paint) {
  const saved = { ...pin };
  return pushMusicUndo(ctx, {
    accountId: saved.accountId,
    label: 'Pinned to Today.',
    toast: 'Pinned to Today. Pins stay on this Mac.',
    undo: () => {
      if (!listPins().some((p) => p.id === saved.id)) return { ok: false, reason: 'Not undone: that pin is no longer on Today.' };
      if (!removePin(saved.id)) return false;
      showToast('info', 'Removed from Today.');
      paint();
      return true;
    },
  });
}

/** A removed pin's undo: pin the same thing again, with its first pinned day. */
export function pushPinRemovedUndo(ctx, pin, paint) {
  const saved = { ...pin };
  return pushMusicUndo(ctx, {
    accountId: saved.accountId,
    label: 'Removed from Today.',
    undo: () => {
      const r = addPin({
        accountId: saved.accountId, kind: saved.kind, ref: saved.ref, label: saved.label,
        route: saved.route, section: saved.section,
      }, { now: saved.pinnedAt || null });
      if (!r) return false;
      showToast('info', 'Pinned to Today again.');
      paint();
      return true;
    },
  });
}
