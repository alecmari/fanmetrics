// screens/playlisting/handlers.js — Playlisting delegated actions + route loader.
//
// Per-screen handler module for the 3.5 rewire (mirrors screens/discography/handlers.js).
// Handlers mutate the ONE shared `state` object (passed as `ctx` by the central
// dispatch) and re-render via the shared `ctx._rerenderWithLoad` hook — never a
// second render loop (REWIRE-ARCHITECTURE rules 1 & 2).
//
// This screen owns THREE filter dropdowns: status, platform and song (track).
// All store on the shared `ctx.playlistingFilter` object (which app.js
// initialises to `{ status: '', platform: '', track: '' }`; '' = All). Each
// action reassigns a FRESH object — never mutates in place — to satisfy
// REWIRE-ARCHITECTURE rule 4.
//
// Playlisting is ARTIST-LEVEL: the loader NEVER threads a personaId
// (REWIRE-ARCHITECTURE rule 6). Pitch submissions are account-scoped.
import { loadPlaylistingVM } from './adapter.js';
import { buildApprovalDigest, buildDigestMailto } from './digest.js';
import { confirmModal, showToast } from '../../../core/toast.js';
import { canWriteOwnerData } from '../../../state/collect-role.js';
import { ownerToolOutcome } from '../../../adapters/owner-tool-outcome.js';
// PD-23: both Pitch Desk dialogs declared `role="dialog" aria-modal="true"`
// and honoured none of it — focus stayed on <body>, Tab walked the page behind
// them, and neither appeared in app.js's Escape cascade. installDialogFocusTrap
// is called at module scope (boot-eager, inert while the dialog is absent from
// the DOM, and selector-based so it survives every full re-render);
// focusFirstIn moves focus in on open. Escape lives in app.js with the other
// twelve overlays.
import { installDialogFocusTrap, focusFirstIn } from '../../../components/dialog-focus.js';
// w2b1 (u25, 2026-09-25): the per-Mac record of pitches moved between artists.
import { recordMove, forgetMove } from './moves.js';
import { setPlaylistsSong, loadPlaylistsSongDetail, peekPlaylistSnapshots } from '../../../adapters/playlists-adapter.js';
import { layerAbove } from '../../../core/focus-layers.js';
// 1.9 Plan D Releases Task 10: the screen's undo goes on the one shared stack.
import { pushMusicUndo } from '../undo-entry.js';

// render-efficiency-8: module-level debounce timer for the search box. The
// search handler fired a full IPC reload (_rerenderWithLoad) on EVERY keystroke;
// we coalesce bursts of typing into a single reload after a short pause.
const SEARCH_DEBOUNCE_MS = 250;
let searchDebounceTimer = null;

// HARD-015: every handler below that WRITES a pitch_submissions row (delete,
// reassign, status update, log-pitch) used to call `ctx._rerenderWithLoad()`
// on success without invalidating `ctx.playlisting` first. `_rerenderWithLoad`
// → app.js's `rerenderWithLoad()` → `loadRouteData()` → Music's own loader
// (screens/music/handlers.js `_load()`, line ~1105) only refetches the
// pitching VM when `!state.playlisting` — the VM SURVIVES a write (nothing
// nulls it on this path), so that guard stayed false and the reload was a
// no-op: the table and every KPI derived from `ctx.playlisting`
// (screens/music/pitching/view.js's `summary`/`funnel`, built straight off
// `vm`) kept painting the PRE-WRITE rows until an artist switch or a route
// leave (router/index.js's `state.route !== 'music'` clear) happened to null
// it for an unrelated reason.
//
// The fix reuses the loader's EXISTING freshness gate rather than adding a
// second reload mechanism (never a bespoke reload — the house pattern is
// `loadRouteData` via `_rerenderWithLoad`, the same idiom
// `handleBackfillFinished` in app.js uses for the Stage-2A backfill): null
// `ctx.playlisting` (+ `ctx.playlistingArtistId`, mirroring the artist-switch
// invalidation block at screens/music/handlers.js:950-954) right before
// calling `_rerenderWithLoad()`. That re-arms `!state.playlisting`, so the
// very next `_load()` pass calls `_loadPitchingSection`, which refetches the
// playlisting VM, pitch callouts and the pitch-ROI ledger together in one
// `Promise.all` — table and KPIs repaint from the fresh read. Scroll/selection
// preservation is unchanged: `_rerenderWithLoad` already wraps the reload in
// `preserveScrollAround` (app.js:5174), which this call was already going
// through.
function _invalidatePitchingVm(ctx) {
  ctx.playlisting = null;
  ctx.playlistingArtistId = null;
}

// ── Data-fix: Delete pitch row ────────────────────────────────────────────────
// Guarded destructive mutation (confirmModal tone: danger + backup-first).
// On success reloads the playlisting VM so the deleted row disappears.
const DELETE_PITCH_ERROR_MAP = {
  'backup-failed': 'Could not back up the database — nothing was deleted.',
  'not-found':     'Pitch row not found — it may have already been removed.',
  'wrong-account': 'This pitch row does not belong to the current artist.',
  'no-db':         'The database is not ready — please try again in a moment.',
};

// D5 (2026-09-25 optimize-16 w2b1, u25): a Log row stands for one pitch and
// may hold several stored rows (re-capture twins). Every write-side action
// applies to ALL of them — `data-pitch-ids` carries the list; `data-pitch-id`
// alone (older markup) still works as a one-item list.
export function pitchIdsOf(target) {
  const ds = target && target.dataset ? target.dataset : {};
  const list = String(ds.pitchIds || '').split(',').map((x) => x.trim()).filter(Boolean);
  if (list.length) return Array.from(new Set(list));
  return ds.pitchId ? [String(ds.pitchId)] : [];
}

async function deletePitchRow(target, ctx, eventType) {
  if (eventType && eventType !== 'click') return;
  const pitchIds = pitchIdsOf(target);
  const pitchId = pitchIds[0] || null;
  if (!pitchId || !ctx.activeArtistId) return;
  if (!window.api?.v2?.fixes?.deletePitchRows) return;

  const confirmed = await confirmModal({
    title: 'Delete this pitch?',
    message: pitchIds.length > 1
      ? `Removes this pitch (${pitchIds.length} stored copies from re-captures). A backup is taken first, and you can undo it right after.`
      : 'Removes this pitch. A backup is taken first, and you can undo it right after.',
    confirmLabel: 'Delete pitch',
    cancelLabel: 'Cancel',
    tone: 'danger',
  });
  if (!confirmed) return;

  const artist = ctx.activeArtistId;
  let result;
  try {
    result = await window.api.v2.fixes.deletePitchRows({
      accountId: ctx.activeArtistId,
      pitchIds,
    });
  } catch (err) {
    showToast('error', `Could not delete pitch row: ${err && err.message ? err.message : 'Unknown error'}`);
    return;
  }

  if (result && result.ok) {
    // 1.6 B5: the delete journalled every row; Undo puts them back.
    const token = result.undoToken || null;
    const canUndo = !!(token && window.api?.v2?.fixes?.restorePitchRows && canWriteOwnerData(ctx));
    // Task 10: the Undo is an entry on the one shared stack (⌘Z reaches it),
    // made for the artist the pitch was deleted from.
    if (canUndo) {
      pushMusicUndo(ctx, {
        accountId: artist, label: 'Pitch deleted.', ownerData: true,
        undo: () => restorePitchRowsByToken(token, ctx),
      });
    } else {
      showToast('success', 'Pitch deleted.');
    }
    _invalidatePitchingVm(ctx);
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  } else {
    const code = result && result.code ? result.code : 'unknown';
    const msg = DELETE_PITCH_ERROR_MAP[code] || `Delete failed (${code}).`;
    showToast('error', msg);
  }
}

// 1.6 B5: Undo for a deleted pitch. Since 1.9 Plan D Releases Task 10 it is
// the body of the delete's entry on the shared undo stack: it resolves
// { ok: true } when the rows are back and { ok: false, reason } when not, and
// never toasts its own refusal (the stack says it, once). Writer-only (the
// entry is only valid while canWriteOwnerData). Exported for tests.
const RESTORE_PITCH_ERROR_MAP = {
  'backup-failed': 'Not undone: the database could not be backed up first.',
  'conflict':      'Not undone: that pitch is already back.',
  'not-found':     'Not undone: the artist or the saved rows are gone.',
  'no-db':         'Not undone: the database was not ready.',
};
export async function restorePitchRowsByToken(undoToken, ctx) {
  if (!undoToken || !window.api?.v2?.fixes?.restorePitchRows) return { ok: false, reason: null };
  if (ctx && !canWriteOwnerData(ctx)) return { ok: false, reason: null };
  let res;
  try {
    res = await window.api.v2.fixes.restorePitchRows({ undoToken });
  } catch (err) {
    res = { ok: false, code: 'unknown' };
  }
  if (res && res.ok) {
    showToast('success', res.alreadyRestored ? 'Pitch already restored.' : 'Pitch restored.');
    if (ctx) {
      _invalidatePitchingVm(ctx);
      if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
    }
    return { ok: true };
  }
  const code = res && res.code ? res.code : 'unknown';
  return { ok: false, reason: RESTORE_PITCH_ERROR_MAP[code] || null };
}

// ── Data-fix: Reassign pitch row ──────────────────────────────────────────────
// Move a pitch submission from the active artist to another artist. The target
// artist must be in the workspace. Guarded by confirmModal + backup-first.
const REASSIGN_PITCH_ERROR_MAP = {
  'backup-failed': 'Could not back up the database — nothing was moved.',
  'not-found':     'Pitch row or target artist not found.',
  'wrong-account': 'This pitch row does not belong to the current artist.',
  'no-db':         'The database is not ready — please try again in a moment.',
};

// PD-22: two shapes reach this handler now.
//   · a <button> naming its single target — `click`, target on data attributes;
//   · a <select> target PICKER used when the workspace holds more than one other
//     artist — `change`, target read from the chosen <option> (value = account
//     id, text = display name). Before the picker existed the view hardcoded
//     `otherArtists[0]`, so on a 10-artist workspace every row silently offered
//     an arbitrary destination for an irreversible cross-artist move.
// The select is reset to its placeholder before the confirm opens, so a
// cancelled move does not leave the control reading like the row has moved.
async function reassignPitchRow(target, ctx, eventType) {
  const isSelect = !!(target && target.tagName === 'SELECT');
  if (isSelect) {
    if (eventType && eventType !== 'change') return;
  } else if (eventType && eventType !== 'click') return;

  const pitchIds = pitchIdsOf(target);
  const pitchId = pitchIds[0] || null;
  let toAccountId = target && target.dataset ? target.dataset.toAccountId : null;
  let toArtistName = (target && target.dataset ? target.dataset.toArtistName : null) || 'the other artist';
  if (isSelect) {
    toAccountId = target.value || null;
    const opt = target.selectedOptions && target.selectedOptions[0];
    toArtistName = (opt && opt.textContent) || 'the other artist';
    // Placeholder chosen (or re-chosen) — nothing to do, and nothing to confirm.
    if (!toAccountId) return;
    target.selectedIndex = 0;
  }
  if (!pitchId || !ctx.activeArtistId || !toAccountId) return;
  if (!window.api?.v2?.fixes?.reassignPitchRows) return;

  const fromAccountId = ctx.activeArtistId;
  const fromArtistName = ctx.artistName || 'this artist';
  const count = Number(target && target.dataset && target.dataset.count) || 1;
  const what = count > 1 ? `these ${count} pitches` : 'this pitch';
  const confirmed = await confirmModal({
    title: `Move ${what} to ${toArtistName}?`,
    message: `${count > 1 ? 'They' : 'It'} will show under ${toArtistName} and leave ${fromArtistName}. `
      + `A database backup is taken first, and this Mac records that ${count > 1 ? 'they' : 'it'} came from ${fromArtistName}. `
      + 'You can move it back from the notice that follows.',
    confirmLabel: count > 1 ? `Move ${count} pitches` : 'Move pitch',
    cancelLabel: 'Cancel',
  });
  if (!confirmed) return;

  let result;
  try {
    result = await window.api.v2.fixes.reassignPitchRows({
      fromAccountId,
      toAccountId,
      pitchIds,
    });
  } catch (err) {
    showToast('error', `Could not move the pitch: ${err && err.message ? err.message : 'Unknown error'}`);
    return;
  }

  if (result && result.ok) {
    // Review 8 F2: honest words while the team server has not confirmed it
    // (or this Mac has not taken it in yet); Undo only once it applied here.
    const o = ownerToolOutcome(result, { done: `Moved to ${toArtistName}.` });
    if (o.applied) recordMove({ ids: pitchIds, from: fromAccountId, fromName: fromArtistName, to: toAccountId, toName: toArtistName });
    showToast(o.tone, o.text, o.applied && result.undoable !== false ? {
      duration: 10000,
      action: { label: 'Undo', onClick: () => { undoMove(ctx, { pitchIds, fromAccountId, toAccountId, fromArtistName }); } },
    } : { duration: 10000 });
    _invalidatePitchingVm(ctx);
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  } else if (result && (result.share === 'not_shared' || result.nothingChanged === true || result.busy === true)) {
    showToast(result.busy === true ? 'warn' : 'error', ownerToolOutcome(result).text);
  } else {
    const code = result && result.code ? result.code : 'unknown';
    const msg = REASSIGN_PITCH_ERROR_MAP[code] || (result && typeof result.error === 'string' && result.error) || `Reassign failed (${code}).`;
    showToast('error', msg);
  }
}

// The Undo in the move notice: the same guarded data fix, back the other way.
// Exported for tests (review 9 F2).
export async function undoMove(ctx, { pitchIds, fromAccountId, toAccountId, fromArtistName }) {
  if (!window.api?.v2?.fixes?.reassignPitchRows) return;
  let res;
  try {
    res = await window.api.v2.fixes.reassignPitchRows({ fromAccountId: toAccountId, toAccountId: fromAccountId, pitchIds });
  } catch (err) {
    showToast('error', `Could not move it back: ${err && err.message ? err.message : 'Unknown error'}`);
    return;
  }
  if (res && res.ok) {
    // Review 9 F2: the move back is shared first too; it is forgotten (and
    // said to be done) only once it applied here.
    const o = ownerToolOutcome(res, { done: `Moved back to ${fromArtistName}.` });
    if (o.applied) forgetMove(pitchIds, toAccountId);
    showToast(o.tone, o.text, o.tone === 'success' ? {} : { duration: 10000 });
    _invalidatePitchingVm(ctx);
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  } else if (res && (res.share === 'not_shared' || res.nothingChanged === true || res.busy === true)) {
    showToast(res.busy === true ? 'warn' : 'error', ownerToolOutcome(res).text);
  } else {
    const code = res && res.code ? res.code : 'unknown';
    showToast('error', REASSIGN_PITCH_ERROR_MAP[code] || (res && typeof res.error === 'string' && res.error) || `Could not move it back (${code}).`);
  }
}

// ── the screen's UI bag (ctx.musicPitchUi, already threaded by the Music
// screen). Keyed to the artist: a switch starts from a clean bag. ─────────────
export function patchPitchingUi(ctx, patch) {
  const cur = ctx.musicPitchUi && typeof ctx.musicPitchUi === 'object' ? ctx.musicPitchUi : { lane: 'all', page: 0, sel: 0 };
  const same = !cur.artistId || cur.artistId === ctx.activeArtistId;
  const base = same ? cur : { lane: cur.lane || 'all', page: 0, sel: 0 };
  ctx.musicPitchUi = { ...base, ...patch, artistId: ctx.activeArtistId || null };
  return ctx.musicPitchUi;
}

function _paint(ctx) {
  if (typeof ctx._render === 'function') ctx._render();
  else if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
}

const PITCHING_VIEWS = new Set(['followups', 'curators', 'log']);

// ── the Awaiting row context menu ─────────────────────────────────────────
// One menu at a time, held in the screen's UI bag (musicPitchUi.menu). While
// it is open, Escape closes it and focus returns to its row; the first item
// takes focus so the keyboard path is Menu key → Enter.
let _menuKeyListener = null;

function _disarmRowMenu() {
  if (_menuKeyListener && typeof document !== 'undefined') document.removeEventListener('keydown', _menuKeyListener, true);
  _menuKeyListener = null;
}

function _rowFor(key) {
  if (typeof document === 'undefined' || !key) return null;
  try {
    return Array.from(document.querySelectorAll('[data-context-action="pitching-row-menu"]')).find((el) => el.dataset.rowKey === key) || null;
  } catch (_) {
    return null;
  }
}

export function closeRowMenu(ctx, { restoreFocus = true } = {}) {
  const ui = ctx.musicPitchUi;
  const key = ui && ui.menu ? ui.menu.key : null;
  _disarmRowMenu();
  if (!key) return;
  patchPitchingUi(ctx, { menu: null });
  _paint(ctx);
  if (restoreFocus) {
    const row = _rowFor(key);
    if (row && typeof row.focus === 'function') row.focus();
  }
}

function _armRowMenu(ctx, key) {
  _disarmRowMenu();
  if (typeof document === 'undefined') return;
  const first = document.querySelector('.ptc-menu [data-menu-item]');
  if (first && typeof first.focus === 'function') first.focus();
  _menuKeyListener = (ev) => {
    if (ev.key !== 'Escape') return;
    const open = ctx.musicPitchUi && ctx.musicPitchUi.menu && ctx.musicPitchUi.menu.key === key;
    if (!open) { _disarmRowMenu(); return; }
    // A layer on the focus stack above the menu owns this Escape (ruling R71).
    if (layerAbove(document.querySelector('.ptc-menu'))) return;
    ev.preventDefault();
    ev.stopPropagation();
    closeRowMenu(ctx);
  };
  document.addEventListener('keydown', _menuKeyListener, true);
}
const UNDO_MS = 10000;
let _seenTimer = null;

// Mark every unread outcome seen, with a 10-second Undo. The outcomes leave
// the lane at once; the acknowledgement is written only when the Undo window
// closes, so Undo needs no write at all.
// W2 integrate (2026-09-27): the acknowledgement covers every stored copy of
// each folded decision (its twinIds), not only the kept event's id — the
// notifications read model carries twinIds for exactly this.
export function outcomeAckIds(callouts) {
  const out = [];
  const seen = new Set();
  for (const x of (Array.isArray(callouts) ? callouts : [])) {
    if (!x) continue;
    const all = [x.id, ...(Array.isArray(x.twinIds) ? x.twinIds : [])];
    for (const v of all) {
      if (v == null || v === '') continue;
      const k = String(v);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(k); // the ack channel takes string ids only
    }
  }
  return out;
}

function markOutcomesSeen(ctx) {
  const callouts = (Array.isArray(ctx.pitchCallouts) ? ctx.pitchCallouts : []).filter((x) => x && x.id);
  const ids = callouts.map((x) => x.id);
  if (!ids.length || !ctx.activeArtistId) return;
  const ackIds = outcomeAckIds(callouts);
  const artistId = ctx.activeArtistId;
  patchPitchingUi(ctx, { seenPending: ids });
  _paint(ctx);
  if (_seenTimer) clearTimeout(_seenTimer);
  let undone = false;
  showToast('success', `${ids.length} ${ids.length === 1 ? 'outcome' : 'outcomes'} marked seen.`, {
    duration: UNDO_MS,
    action: { label: 'Undo', onClick: () => {
      undone = true;
      if (_seenTimer) { clearTimeout(_seenTimer); _seenTimer = null; }
      if (ctx.activeArtistId === artistId) { patchPitchingUi(ctx, { seenPending: null }); _paint(ctx); }
    } },
  });
  _seenTimer = setTimeout(async () => {
    _seenTimer = null;
    if (undone) return;
    const ack = window.api?.v2?.notifications?.ack;
    if (typeof ack !== 'function') return;
    let ok = true;
    for (let i = 0; i < ackIds.length; i += 200) {
      try {
        const r = await ack({ ids: ackIds.slice(i, i + 200) });
        if (!r || !r.ok) ok = false;
      } catch (_) { ok = false; }
    }
    if (ctx.activeArtistId !== artistId) return;
    const done = new Set(ids);
    if (ok) {
      ctx.pitchCallouts = (Array.isArray(ctx.pitchCallouts) ? ctx.pitchCallouts : []).filter((x) => !done.has(x.id));
      ctx.notificationsUnseen = ctx.pitchCallouts.length;
    } else {
      showToast('error', 'Could not mark every outcome seen; the ones left are shown again.');
      if (window.api?.v2?.notifications?.loadCallouts) {
        try {
          const fresh = await window.api.v2.notifications.loadCallouts(artistId);
          ctx.pitchCallouts = (fresh && Array.isArray(fresh.events)) ? fresh.events : [];
          if (typeof fresh?.total === 'number') ctx.notificationsUnseen = fresh.total;
        } catch (_) { /* keep what is shown */ }
      }
    }
    patchPitchingUi(ctx, { seenPending: null });
    _paint(ctx);
  }, UNDO_MS);
}

let curatorSearchTimer = null;

installDialogFocusTrap('.lp-modal');
installDialogFocusTrap('.pd-digest-drawer');

// Action handlers registered into core/events.js. Signature:
//   (target, ctx, eventType, event) => …  (ctx === the shared app state)
export const actions = {
  // Filter submissions by status. Native <select> → only act on 'change'.
  // Stores the raw status string ('' = All) on ctx.playlistingFilter and
  // re-renders; the view filters the existing VM rows in place (no reload
  // needed — the full submission set is already in state.playlisting).
  'playlisting-set-status': (target, ctx, eventType) => {
    if (eventType !== 'change') return;
    ctx.playlistingFilter = { ...(ctx.playlistingFilter || {}), status: target.value || '' };
    ctx.playlistingPage = 0;
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  },

  // Filter submissions by platform. Same pattern as status above.
  'playlisting-set-platform': (target, ctx, eventType) => {
    if (eventType !== 'change') return;
    ctx.playlistingFilter = { ...(ctx.playlistingFilter || {}), platform: target.value || '' };
    ctx.playlistingPage = 0;
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  },

  // Filter submissions by song (track title). Same pattern as status above —
  // the value is the adapter-trimmed track title ('' = All songs). The view
  // recomputes the funnel + KPI band from the filtered slice, so picking a song
  // shows that song's funnel.
  'playlisting-set-track': (target, ctx, eventType) => {
    if (eventType !== 'change') return;
    ctx.playlistingFilter = { ...(ctx.playlistingFilter || {}), track: target.value || '' };
    ctx.playlistingPage = 0;
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  },





  // Sort the submissions table by a column. Clicking a new column sorts it desc;
  // clicking the active column flips desc↔asc. Reassigns a FRESH object (never
  // mutates in place — REWIRE-ARCHITECTURE rule 4). The view re-sorts the existing
  // rows in place (no reload needed — the full submission set is already in state).
  'playlisting-sort': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const key = target && target.dataset ? target.dataset.sortKey : null;
    if (!key) return;
    const current = ctx.playlistingSort || { key: 'date', dir: 'desc' };
    const dir = current.key === key && current.dir === 'desc' ? 'asc' : 'desc';
    ctx.playlistingSort = { key, dir };
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  },


  // Pagination: navigate to an explicit page number (0-based). data-page attribute.
  'playlisting-goto-page': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const page = parseInt(target && target.dataset ? target.dataset.page : '', 10);
    if (isNaN(page) || page < 0) return;
    ctx.playlistingPage = page;
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  },

  // Pagination: prev / next. data-dir="prev"|"next".
  'playlisting-page-nav': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const dir = target && target.dataset ? target.dataset.dir : '';
    const current = ctx.playlistingPage || 0;
    if (dir === 'prev') ctx.playlistingPage = Math.max(0, current - 1);
    else if (dir === 'next') ctx.playlistingPage = current + 1;
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  },



  // Item 4: search input — debounced via input event.
  // render-efficiency-8: update the filter state synchronously (keeps
  // ctx.playlistingFilter.search correct + resets the page immediately), but
  // debounce the IPC reload ~250ms so a burst of keystrokes triggers ONE reload
  // after the user pauses instead of one per character. A non-'input' event
  // (an explicit 'change'/'search' commit, e.g. Enter or clear) fires the
  // reload immediately and cancels any pending debounced reload.
  'playlisting-search': (target, ctx, eventType) => {
    if (eventType !== 'input' && eventType !== 'change' && eventType !== 'search') return;
    const val = target ? (target.value || '') : '';
    ctx.playlistingFilter = { ...(ctx.playlistingFilter || {}), search: val };
    ctx.playlistingPage = 0;

    const fireReload = () => {
      if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
    };

    if (searchDebounceTimer != null) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }

    if (eventType === 'input') {
      searchDebounceTimer = setTimeout(() => {
        searchDebounceTimer = null;
        fireReload();
      }, SEARCH_DEBOUNCE_MS);
    } else {
      // Explicit commit ('change'/'search'): reload now, no debounce.
      fireReload();
    }
  },




  // Pitch Desk §6: a kanban card click focuses the log on that curator — sets
  // the search filter to the curator name and switches to the row view.
  'pitchdesk-focus-curator': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const curator = target && target.dataset ? (target.dataset.curator || '') : '';
    if (!curator) return;
    // w2b1 (u25): the Curators tab, found by this curator's name.
    patchPitchingUi(ctx, { curatorQuery: curator });
    ctx.playlistingViewMode = 'curators';
    _paint(ctx);
  },

  // Pitch Desk §9: digest preview drawer open / close.
  'pitchdesk-digest-open': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    ctx.pitchdeskDigestOpen = true;
    if (typeof ctx._render === 'function') ctx._render();
    else if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
    // PD-23: land the keyboard inside the drawer it just opened.
    focusFirstIn('.pd-digest-drawer');
  },
  'pitchdesk-digest-close': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    ctx.pitchdeskDigestOpen = false;
    if (typeof ctx._render === 'function') ctx._render();
    else if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  },
  // Pitch Desk §9: copy the plain-text digest draft to the clipboard (mirrors
  // the house creative-copy-text pattern — navigator.clipboard.writeText).
  'pitchdesk-digest-copy': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const digest = buildApprovalDigest(ctx.playlisting, { artistName: ctx.artistName });
    try {
      await navigator.clipboard?.writeText(digest.body);
      showToast('success', 'Digest draft copied.');
    } catch (_) {
      showToast('error', 'Could not copy the digest draft.');
    }
  },

  // Artist-update draft → the user's mail app. mailto: cannot go through the
  // https-only open-link gate, so it has its own main-process channel; a refusal
  // or a too-long draft falls back to the clipboard rather than doing nothing.
  'pitchdesk-digest-mail': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const digest = buildApprovalDigest(ctx.playlisting, { artistName: ctx.artistName });
    let res = null;
    try {
      res = await window.api.shell.openMail(buildDigestMailto(digest));
    } catch (_) { res = null; }
    if (res && res.ok) return;
    const reason = res && res.code === 'TOO_LONG'
      ? 'The draft is too long for a mail link, so it was copied instead.'
      : 'Could not open your mail app. The draft was copied instead.';
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') throw new Error('no clipboard');
      await navigator.clipboard.writeText(digest.body);
      showToast('info', reason);
    } catch (_) {
      showToast('error', res && res.code === 'TOO_LONG'
        ? 'The draft is too long for a mail link and could not be copied.'
        : 'Could not open your mail app or copy the draft.');
    }
  },

  // Item 6: view mode toggle (rows | curators).
  // w2b1 (u25): the three tabs, Follow-ups | Curators | Log.
  'playlisting-set-view': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    // 1.9 Plan D Task 11: the K2 tabs carry data-value; the older links data-view.
    const raw = target && target.dataset ? (target.dataset.view || target.dataset.value || 'followups') : 'followups';
    const view = PITCHING_VIEWS.has(raw) ? raw : 'followups';
    ctx.playlistingViewMode = view;
    ctx.playlistingPage = 0;
    _paint(ctx);
  },

  // Show the rows a lane folds away ("3 more · Show"), or every curator.
  'pitching-ui': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const key = target && target.dataset ? target.dataset.key : '';
    if (!key) return;
    const cur = (ctx.musicPitchUi && ctx.musicPitchUi.artistId === ctx.activeArtistId && ctx.musicPitchUi.open) || {};
    patchPitchingUi(ctx, { open: { ...cur, [key]: !cur[key] } });
    _paint(ctx);
  },

  // The Daily Playlists reconcile sheet ("Review ›").
  'pitching-review-open': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    patchPitchingUi(ctx, { reviewOpen: true });
    _paint(ctx);
    focusFirstIn('.pd-digest-drawer');
  },
  'pitching-review-close': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    patchPitchingUi(ctx, { reviewOpen: false });
    _paint(ctx);
  },

  // Recent outcomes: "Mark all seen", undoable for 10 seconds.
  'pitching-mark-seen': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    markOutcomesSeen(ctx);
  },

  // Awaiting: the row context menu (§5.4 "Remind me appears on row hover,
  // focus and context menu"). Rows carry data-context-action; app.js
  // dispatches it on `contextmenu` (right-click, the Menu key, ⇧F10). The
  // menu sits at the pointer, or at the row when opened from the keyboard.
  'pitching-row-menu': (target, ctx, eventType, event) => {
    if (eventType !== 'contextmenu') return;
    const key = target && target.dataset ? String(target.dataset.rowKey || '') : '';
    if (!key) return;
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    let x = event && Number(event.clientX);
    let y = event && Number(event.clientY);
    if (!(x > 0 || y > 0) && target && typeof target.getBoundingClientRect === 'function') {
      const r = target.getBoundingClientRect();
      x = r.left + 24;
      y = r.top + Math.min(r.height, 28);
    }
    const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 0;
    const vh = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 0;
    if (vw) x = Math.min(x || 0, vw - 180);
    if (vh) y = Math.min(y || 0, vh - 56);
    patchPitchingUi(ctx, { menu: { key, x: Math.max(0, x || 0), y: Math.max(0, y || 0) } });
    _paint(ctx);
    _armRowMenu(ctx, key);
  },
  'pitching-row-menu-close': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    closeRowMenu(ctx);
  },

  // Awaiting: "Remind me" adds a task to this artist's Journal.
  'pitching-remind': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (target && target.dataset && target.dataset.menuItem != null) closeRowMenu(ctx, { restoreFocus: false });
    const body = target && target.dataset ? String(target.dataset.text || '').trim() : '';
    const api = window.api?.v2?.journal;
    if (!body || !ctx.activeArtistId) return;
    if (!api || typeof api.create !== 'function') {
      showToast('info', 'The Journal is not available in this build, so no reminder was added.');
      return;
    }
    try {
      const res = await api.create(ctx.activeArtistId, { body: body.slice(0, 3900), kind: 'task', scopeType: 'artist' });
      if (res && res.error) throw new Error(res.error);
      showToast('success', 'Added to this artist’s Journal tasks.');
    } catch (err) {
      showToast('error', `Could not add the reminder: ${err && err.message ? err.message : 'Unknown error'}`);
    }
  },

  // Pitch next: "Log pitch" opens the log form already filled in.
  'pitching-log-prefill': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (ctx && !canWriteOwnerData(ctx)) return;
    const ds = (target && target.dataset) || {};
    ctx.playlistingLogPitchOpen = true;
    ctx.playlistingLogPitchDraft = {
      platformKey: ds.platformKey || '', playlistName: ds.playlist || '', curatorName: ds.curator || '',
      trackTitleFree: ds.track || '',
    };
    ctx.playlistingLogPitchError = '';
    _paint(ctx);
    focusFirstIn('.lp-modal', '.lp-body .lp-input');
  },

  // Playlists: choose the song (segmented button, the matrix column head, or
  // the pop-up above six songs). Reads that song's stations and playlists —
  // local reads only — then repaints. A Retry re-reads a failed song.
  'playlists-song': async (target, ctx, eventType) => {
    const isSelect = !!(target && target.tagName === 'SELECT');
    if (isSelect ? eventType !== 'change' : (eventType && eventType !== 'click')) return;
    const key = isSelect ? String(target.value || '') : String((target && target.dataset && (target.dataset.song || target.dataset.value)) || '');
    const artistId = ctx.activeArtistId;
    if (!key || !artistId) return;
    setPlaylistsSong(artistId, key);
    const pending = loadPlaylistsSongDetail(artistId, ctx.playlisting, key);
    _paint(ctx);
    try { await pending; } catch (_) { /* the cell records the failure */ }
    if (ctx.activeArtistId === artistId && peekPlaylistSnapshots(artistId)) _paint(ctx);
  },

  // Curators: find a curator or playlist (debounced; render only).
  'pitching-curator-search': (target, ctx, eventType) => {
    if (eventType !== 'input' && eventType !== 'change') return;
    const q = target ? String(target.value || '') : '';
    if (curatorSearchTimer) clearTimeout(curatorSearchTimer);
    curatorSearchTimer = setTimeout(() => {
      curatorSearchTimer = null;
      patchPitchingUi(ctx, { curatorQuery: q });
      _paint(ctx);
    }, SEARCH_DEBOUNCE_MS);
  },
  'pitching-curator-clear': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    patchPitchingUi(ctx, { curatorQuery: '' });
    _paint(ctx);
  },

  // Item 2c: status update select.
  'pitch-status-update': async (target, ctx, eventType) => {
    if (eventType !== 'change') return;
    const pitchIds = pitchIdsOf(target);
    const status = target ? target.value : null;
    if (!pitchIds.length || !status || !ctx.activeArtistId) return;
    if (!window.api?.v2?.playlisting?.updateStatus) return;
    let result;
    try {
      // D5: every stored twin gets the new status, or the untouched twin
      // would bring the old status back on the next read.
      for (const pitchId of pitchIds) {
        result = await window.api.v2.playlisting.updateStatus({
          accountId: ctx.activeArtistId,
          pitchId,
          status,
        });
        if (!result || !result.ok) break;
      }
    } catch (err) {
      showToast('error', `Could not update status: ${err && err.message ? err.message : 'Unknown error'}`);
      return;
    }
    if (result && result.ok) {
      showToast('success', `Status set to ${({ pending: 'awaiting', accepted: 'approved', rejected: 'declined' })[status] || status}.`);
      _invalidatePitchingVm(ctx);
      if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
    } else {
      const code = result && result.code ? result.code : 'unknown';
      showToast('error', `Status update failed (${code}).`);
    }
  },

  // Item 2c: Log pitch modal open/close/field/submit.
  'playlisting-log-pitch': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    ctx.playlistingLogPitchOpen = true;
    ctx.playlistingLogPitchDraft = {};
    ctx.playlistingLogPitchError = '';
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
    // PD-23: focus the first FIELD, not the dialog's own close x — a user who
    // opened "Log pitch" wants to type a track, and the x is only an exit.
    focusFirstIn('.lp-modal', '.lp-body .lp-input');
  },

  'playlisting-log-pitch-close': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    ctx.playlistingLogPitchOpen = false;
    ctx.playlistingLogPitchDraft = {};
    ctx.playlistingLogPitchError = '';
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  },

  'lp-field': (target, ctx, eventType) => {
    if (eventType !== 'input' && eventType !== 'change') return;
    const field = target && target.dataset ? target.dataset.field : null;
    if (!field) return;
    ctx.playlistingLogPitchDraft = {
      ...(ctx.playlistingLogPitchDraft || {}),
      [field]: target.value || '',
    };
    // No re-render needed for draft field changes (the input stays focused).
  },

  'playlisting-log-pitch-submit': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (!ctx.activeArtistId) return;
    const draft = ctx.playlistingLogPitchDraft || {};

    // Validation.
    if (!draft.platformKey) {
      ctx.playlistingLogPitchError = 'Platform is required.';
      if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
      return;
    }

    // Prefer free-text track over dropdown selection when both filled.
    const trackTitle = (draft.trackTitleFree && draft.trackTitleFree.trim())
      ? draft.trackTitleFree.trim()
      : (draft.trackTitle && draft.trackTitle.trim()) || null;

    // PD-26: platform was the ONLY required field, so a pitch with no track, no
    // playlist and no curator saved cleanly — and then rendered in the log as the
    // "Imported result — curator details not captured" husk row (view.js's
    // curator-and-playlist-both-absent branch), a shape that exists to describe a
    // lossy sheet import, not something a user just typed. Require at least one
    // identifying field so that husk can no longer be created by hand.
    const playlistName = (draft.playlistName || '').trim();
    const curatorName = (draft.curatorName || '').trim();
    if (!trackTitle && !playlistName && !curatorName) {
      ctx.playlistingLogPitchError = 'Add at least one of track, playlist or curator — a pitch with none of the three cannot be identified in the log.';
      if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
      return;
    }

    // PD-26: credits. Already on the IPC contract; the renderer never sent it,
    // so a hand-logged acceptance entered the cost-per-placement math as a FREE
    // placement. Blank stays null (NULL ≠ 0 — "not recorded" is not "cost
    // nothing"); a non-numeric or negative entry is refused rather than coerced.
    let credits = null;
    if (draft.credits != null && String(draft.credits).trim() !== '') {
      const n = Number(draft.credits);
      if (!Number.isFinite(n) || n < 0) {
        ctx.playlistingLogPitchError = 'Credits spent must be a number of 0 or more, or left blank.';
        if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
        return;
      }
      credits = n;
    }

    ctx.playlistingLogPitchBusy = true;
    ctx.playlistingLogPitchError = '';
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();

    let result;
    try {
      result = await window.api.v2.playlisting.addPitch({
        accountId:    ctx.activeArtistId,
        platformKey:  draft.platformKey,
        trackTitle,
        playlistName: playlistName || null,
        curatorName:  curatorName  || null,
        datePitched:  draft.datePitched  || null,
        status:       draft.status       || 'pending',
        credits,
        notes:        draft.notes        || null,
      });
    } catch (err) {
      ctx.playlistingLogPitchBusy = false;
      ctx.playlistingLogPitchError = err && err.message ? err.message : 'Unknown error';
      if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
      return;
    }

    ctx.playlistingLogPitchBusy = false;
    if (result && result.ok) {
      ctx.playlistingLogPitchOpen = false;
      ctx.playlistingLogPitchDraft = {};
      ctx.playlistingLogPitchError = '';
      showToast('success', 'Pitch logged.');
      _invalidatePitchingVm(ctx);
      if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
    } else {
      const code = result && result.code ? result.code : 'unknown';
      ctx.playlistingLogPitchError = `Could not log pitch (${code}).`;
      if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
    }
  },

  // Data-fix actions — see handler functions above.
  'pitch-row-delete':   deletePitchRow,
  'pitch-row-reassign': reassignPitchRow,
  // The misattribution caution's "Move to …" (several pitches at once).
  'pitch-rows-reassign': reassignPitchRow,


};

// ── F-07: THE KEYBOARD CONTRACT FOR THE SORTABLE TABLE HEADERS ──────────────
// House pattern copied verbatim from content/handlers.js's `initContentKeyboard`:
// a single guarded, idempotent document keydown, scoped to this screen's own
// root (`#pd-page`) so it can never reach another screen, that activates the
// focused element by clicking it — the same node a mouse user would hit, so
// there is exactly one code path per gesture (view.js's `sortTh` `_th`-style
// comment explains why the `<th>` stays `role=columnheader` + `tabindex="0"`
// rather than `role="button"`).
let _pitchingKeyboardBound = false;
export function initPitchingKeyboard() {
  if (_pitchingKeyboardBound || typeof document === 'undefined' || !document.addEventListener) return false;
  _pitchingKeyboardBound = true;
  document.addEventListener('keydown', (event) => {
    const el = document.activeElement;
    if (!el) return;

    // ── U4.2 LEDGER · ARROW NAVIGATION FOR THE ROVING SUBMISSION LIST ────────
    // SCOPED BY THE ROW ITSELF, not by `#pd-page`. The submissions list lives
    // in Music's pitching CENTRE PANE (screens/music/pitching.js, `.mpt-rows`),
    // which is a different surface from the pitch desk `#pd-page` the
    // Enter/Space branch below is scoped to — gating this branch on that root
    // would have made it dead code. `.mpt-row` exists nowhere else in the
    // product, so membership in the class is exact scoping on its own, and the
    // sibling walk below is confined to the row's own container.
    // ────────────────────────────────────────────────────────────────────────
    // pitching.js gives the submission list ONE tab stop (the selected row, or
    // the first). Arrow keys are what replaces the per-row tab stops that
    // removal cost — without them the list would be one stop and no way to
    // reach the rest of it from the keyboard, which is a worse defect than the
    // one being fixed.
    //
    // FOCUS ONLY. Moving focus does NOT select: a submission row's click
    // changes which submission the detail pane is showing, and an arrow key
    // that silently re-targeted the pane would make the list impossible to
    // browse. Enter/Space still select, through the same click path a mouse
    // uses. The roving tabindex is moved with the focus so a later Tab away
    // and back returns to where the user actually is.
    if (el.classList && el.classList.contains('mpt-row')) {
      const KEYS = { ArrowDown: 1, ArrowUp: -1, Home: 'first', End: 'last' };
      const step = KEYS[event.key];
      if (step !== undefined) {
        const rows = Array.prototype.slice.call(
          (el.parentNode && el.parentNode.querySelectorAll)
            ? el.parentNode.querySelectorAll('.mpt-row') : [],
        );
        const at = rows.indexOf(el);
        if (rows.length && at >= 0) {
          let next = at;
          if (step === 'first') next = 0;
          else if (step === 'last') next = rows.length - 1;
          else next = Math.min(rows.length - 1, Math.max(0, at + step));
          if (next !== at) {
            event.preventDefault();
            el.setAttribute('tabindex', '-1');
            rows[next].setAttribute('tabindex', '0');
            rows[next].focus();
          }
          return;
        }
      }
    }

    // ── WAVE-4 LIVE-QA · D4 · ARROW NAVIGATION FOR THE KANBAN BOARD ─────────
    // Same shape as the `.mpt-row` branch above, one dimension wider: the
    // pitch desk's curator board is a grid of columns, so Up/Down walk a
    // column and Left/Right cross between them.
    //
    // WHY IT EXISTS: view.js just took 461 of the board's 462 cards out of the
    // tab order (one roving stop per column). Without arrow keys that would
    // make the other 458 cards unreachable by keyboard — a worse defect than
    // the 568-press traversal it fixes. The roving `tabindex` moves with the
    // focus, so tabbing away and back returns to where the user actually is.
    //
    // FOCUS ONLY, never selection. A card's activation
    // (`pitchdesk-focus-curator`) rewrites the log filter AND switches the desk
    // to the rows view — an arrow key that did that silently would make the
    // board impossible to browse. Enter/Space still activate, through the
    // branch below, which sees `tabindex === '0'` on the focused card because
    // this branch put it there.
    //
    // Scoped by class membership like the row branch: `.pd-k-card` exists
    // nowhere else in the product, and every walk is confined to the card's
    // own `.pd-kanban` board.
    if (el.classList && el.classList.contains('pd-k-card')) {
      const VERT = { ArrowDown: 1, ArrowUp: -1, Home: 'first', End: 'last' };
      const HORIZ = { ArrowLeft: -1, ArrowRight: 1 };
      const vert = VERT[event.key];
      const horiz = HORIZ[event.key];
      if (vert !== undefined || horiz !== undefined) {
        const body = el.closest ? el.closest('.pd-k-col-body') : null;
        const board = el.closest ? el.closest('.pd-kanban') : null;
        const cards = body
          ? Array.prototype.slice.call(body.querySelectorAll('.pd-k-card'))
          : [];
        const at = cards.indexOf(el);
        if (cards.length && at >= 0) {
          let target = null;
          if (vert !== undefined) {
            let next = at;
            if (vert === 'first') next = 0;
            else if (vert === 'last') next = cards.length - 1;
            else next = Math.min(cards.length - 1, Math.max(0, at + vert));
            if (next !== at) target = cards[next];
          } else if (board) {
            // Across columns: land on the same depth in the neighbouring
            // column, clamped to what that column actually holds. A column
            // with no cards is SKIPPED rather than swallowing the press —
            // its empty state is not a destination.
            const bodies = Array.prototype.slice.call(board.querySelectorAll('.pd-k-col-body'));
            let ci = bodies.indexOf(body);
            while (ci >= 0) {
              ci += horiz;
              if (ci < 0 || ci >= bodies.length) break;
              const sibs = Array.prototype.slice.call(bodies[ci].querySelectorAll('.pd-k-card'));
              if (sibs.length) {
                target = sibs[Math.min(sibs.length - 1, at)];
                break;
              }
            }
          }
          if (target) {
            event.preventDefault();
            el.setAttribute('tabindex', '-1');
            target.setAttribute('tabindex', '0');
            target.focus();
          }
          return;
        }
      }
    }

    if (event.key !== 'Enter' && event.key !== ' ') return;
    const root = document.getElementById('pd-page');
    if (!root || !root.contains(el)) return;
    if (el.dataset && el.dataset.action && el.getAttribute
      && el.getAttribute('tabindex') === '0') {
      event.preventDefault();
      el.click();
    }
  });
  return true;
}

// Route loader. Composes the Playlisting page VM from the v2 playlisting read path.
// ARTIST-LEVEL: never pass a personaId (REWIRE-ARCHITECTURE rule 6).
export async function load(state) {
  initPitchingKeyboard();
  if (!state.activeArtistId) {
    state.playlisting = null;
    state.pitchCallouts = null;
    return;
  }
  // DEEP-015: capture the artist this load is scoped to before the await; a
  // newer artist switch may resolve first while these are in flight. Bail
  // before writing so the stale VM (scoped to the OLD artist) never overwrites
  // the newer load's state.
  const loadArtist = state.activeArtistId;
  // Load the playlisting VM and the unacknowledged callout events in parallel.
  const [vm, calloutsResult] = await Promise.all([
    loadPlaylistingVM(state.activeArtistId, { workspaceArtists: state.workspace && state.workspace.artists }),
    (window.api?.v2?.notifications?.loadCallouts
      ? window.api.v2.notifications.loadCallouts(state.activeArtistId).catch(() => null)
      : Promise.resolve(null)
    ),
  ]);
  if (state.activeArtistId !== loadArtist) return;
  state.playlisting = vm;
  state.pitchCallouts = (calloutsResult && Array.isArray(calloutsResult.events))
    ? calloutsResult.events
    : [];
}
