// overlays/artist-window-actions.js — the Accounts & history sheet's
// delegated actions that need the app spine.
//
// 2026-09-25 optimize-16 w1d (DESIGN-1.6 §8, 1.1a spine): MOVED VERBATIM out
// of app.js's handleAction switch so unit 1.5 (owner objects & accounts →
// overlays/accounts-history.js) can own the artist window end to end without
// editing the app spine.
//
// 2026-09-25 optimize-16 w1e (unit 1.5): the artist window became the
// Accounts & history sheet (§5.10). New here:
//   · open: the sheet remembers the control it grew from, reads the history
//     summary (accounts:history-summary) and the master schedule switch;
//   · 'ah-done' saves when the draft changed (Cancel discards);
//   · 'ah-move-persona' — "Move to…" with a 10-second Undo toast;
//   · 'ah-hide-span' / 'ah-show-span' — G-FB, display-only;
//   · 'ah-delete-history' — ACCOUNTS.DELETE_PLATFORM behind a counted confirm;
//   · the Add account form (through 'artist-drawer-add-compound', the
//     writer-only verb), 'ah-persona-save', 'ah-history-retry';
//   · removal needs the artist's name typed, and also clears the artist's
//     pins on this Mac (the dry run's counts are the sheet's; see
//     accounts-history.js 'artist-drawer-remove', which is no longer
//     shadowed here — w1d's copy overrode the dry-run handler).
//
// The app hands in the few spine functions the handlers need once, at module
// evaluation (`installArtistWindowActions(deps)`); the actions then register
// in the ordinary action registry (core/events.js).

import {
  buildAccountPayload,
  checkSession,
  createAccount,
  getAccountById,
  loadSettingsBundle,
  loginSession,
  logoutSession,
  nextCompoundKey,
  readAutoScrapeFor,
  readMasterAutoCollect,
  removeAccount,
  setAutoScrapeFor,
  updateAccount,
  loadAccountHistory,
  moveAccountToPersona,
  hideSpanOnCharts,
  showSpanOnCharts,
  basePlatform,
  BASE_PLATFORMS,
} from '../adapters/accounts-adapter.js';
import { createPersona, updatePersona } from '../adapters/personas-adapter.js';
import { loadSessionInventory } from '../adapters/sessions-adapter.js';
import { removePinsFor } from '../adapters/pins-adapter.js';
import { makeDraftFromAccount, makeEmptyDraft, draftIsDirty } from './accounts-history.js';
import { registerActions } from '../core/events.js';
import { showToast, confirmModal } from '../core/toast.js';
import { getPlatformMeta } from '../lib.js';
import { fmtCount } from '../lib/passport-format.js';
import { canWriteOwnerData } from '../state/collect-role.js';
import { ownerToolOutcome } from '../adapters/owner-tool-outcome.js';
import {
  previewMerge, runMerge, applyMergePreview, openMergeChoiceSheet, previewMove, runMove, undoTool, loadToolHistory,
  mergePreviewMessage, movePreviewMessage,
} from './artist-tools.js';

let _deps = null;

function deps() {
  if (!_deps) throw new Error('artist-window-actions: installArtistWindowActions() has not run');
  return _deps;
}

function _state() { return deps().state; }
function _render() { deps().render(); }

const UNDO_MS = 10000;

function _platformName(key) {
  const m = getPlatformMeta(basePlatform(key));
  return (m && m.name) || basePlatform(key);
}

function _originOf(trigger) {
  try {
    if (!trigger || typeof trigger.getBoundingClientRect !== 'function') return null;
    const r = trigger.getBoundingClientRect();
    if (!r || !(r.width || r.height)) return null;
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  } catch (_) { return null; }
}

async function _loadHistoryInto(drawer) {
  if (!drawer || drawer.mode !== 'edit' || !drawer.accountId) return;
  const state = _state();
  drawer.history = { status: 'loading', data: null };
  const accountId = drawer.accountId;
  // 1.6 B5 tools: the other artists (merge / move targets) and this artist's
  // merge/move History. Writer Mac only — a reader gets neither.
  drawer.canWriteOwner = canWriteOwnerData(state);
  const roster = (state.workspace && Array.isArray(state.workspace.artists)) ? state.workspace.artists : [];
  drawer.toolArtists = drawer.canWriteOwner
    ? roster.filter((a) => a && a.id && a.id !== accountId).map((a) => ({ id: a.id, name: a.name || '' }))
    : [];
  const [next, toolHistory] = await Promise.all([
    loadAccountHistory(accountId),
    drawer.canWriteOwner ? loadToolHistory(accountId) : Promise.resolve([]),
  ]);
  if (state.artistDrawer !== drawer || drawer.accountId !== accountId) return;
  drawer.history = next;
  drawer.toolHistory = toolHistory;
  _render();
}

// ── 1.6 B5 merge / move / undo ───────────────────────────────────────────────
// Preview (exact counts from the executing planner) → explicit confirm →
// backup + one transaction → toast with Undo. The Undo token is captured at
// run time, so it never acts on whichever sheet is open later.
async function _afterTool(keepOpenId) {
  const d = deps();
  try { await d.refreshWorkspace(); } catch (_) { /* repaint anyway */ }
  const drawer = _state().artistDrawer;
  if (drawer && drawer.accountId && drawer.accountId !== keepOpenId && !(_state().workspace?.artists || []).some((a) => a.id === drawer.accountId)) {
    _state().artistDrawer = null;
  }
  const open = _state().artistDrawer;
  if (open && open.mode === 'edit') await _loadHistoryInto(open); else _render();
}

function _undoToast(text, token) {
  showToast('success', text, {
    duration: UNDO_MS,
    action: { label: 'Undo', onClick: () => { _runUndo(token); } },
  });
}

// Review 8 F2: say what the tool really did (shared, still being confirmed,
// on the team server but not here yet) and offer Undo only once it applied.
function _toolOutcomeToast(res, done) {
  const o = ownerToolOutcome(res, { done });
  if (o.undo) _undoToast(o.text, res.undoToken);
  else showToast(o.tone, o.text, o.tone === 'success' ? {} : { duration: UNDO_MS });
  return o;
}

// Review 9 F2: an Undo is itself shared first; its toast says what really
// happened (still being confirmed, not on this Mac yet, not shared) and never
// offers another Undo.
async function _runUndo(token) {
  const res = await undoTool(token);
  const done = res && res.alreadyUndone ? 'Already undone.' : 'Undone — everything is back where it was.';
  const o = ownerToolOutcome(res, { done, failed: 'Couldn’t undo that change.' });
  showToast(o.tone === 'success' ? 'info' : o.tone, o.text, o.tone === 'success' ? {} : { duration: UNDO_MS });
  if (res && res.ok) await _afterTool(null);
}

export async function openArtistDrawer({ mode, accountId = null, trigger = null }) {
  const state = _state();
  let existing = null;
  if (mode === 'edit' && accountId) {
    try {
      existing = await getAccountById(accountId);
    } catch (error) {
      showToast('error', 'Couldn’t load that artist. Try again; if it keeps failing, quit and reopen the app.');
      _render();
      return;
    }
    if (!existing) {
      showToast('error', 'Artist not found. Reload the roster and try again.');
      _render();
      return;
    }
  }
  let autoScrapeEnabled = true;
  let master = null;
  if (mode === 'edit' && existing) {
    const settings = await loadSettingsBundle();
    autoScrapeEnabled = readAutoScrapeFor(settings, existing.id);
    master = readMasterAutoCollect(settings);
  }
  const drawer = {
    mode,
    accountId: existing ? existing.id : null,
    existing,
    draft: existing ? makeDraftFromAccount(existing) : makeEmptyDraft(),
    busy: false,
    error: null,
    confirmRemove: false,
    sessionState: {},
    autoScrapeEnabled,
    autoScrapeBusy: false,
    autoScrapeError: null,
    // w1e — the sheet
    tab: 'accounts',
    history: mode === 'edit' ? { status: 'loading', data: null } : null,
    schedule: { master },
    openedAt: Date.now(),
    origin: _originOf(trigger),
    menuKey: null,
    editKey: null,
    adding: mode === 'add' ? { base: 'instagram', username: '' } : null,
    personaEdit: null,
    removeTyped: '',
    showAllCounts: false,
    spanBusy: null,
  };
  state.artistDrawer = drawer;
  _render();
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      if (typeof document === 'undefined') return;
      // Add: straight to the name. Edit: the dialog itself (typing into the
      // title by accident would rename the artist).
      const el = mode === 'add'
        ? document.getElementById('artist-drawer-name')
        : document.querySelector('.am-modal .ah-seg__b.is-on');
      if (el) {
        el.focus();
        if (mode === 'add' && typeof el.select === 'function') el.select();
      }
    });
  }
  if (mode === 'edit') await _loadHistoryInto(drawer);
}

function focusCompoundInput(platformKey) {
  if (typeof requestAnimationFrame !== 'function') return;
  requestAnimationFrame(() => {
    const row = document.querySelector(`[data-platform-row="${CSS.escape(platformKey)}"]`);
    if (!row) return;
    const input = row.querySelector('input[data-field="platform-username"]');
    if (input) input.focus();
  });
}

async function toggleAutoScrape(nextEnabled) {
  const state = _state();
  const drawer = state.artistDrawer;
  if (!drawer || !drawer.accountId) return;
  const prior = drawer.autoScrapeEnabled;
  drawer.autoScrapeEnabled = nextEnabled;
  drawer.autoScrapeBusy = true;
  drawer.autoScrapeError = null;
  _render();
  try {
    await setAutoScrapeFor(drawer.accountId, nextEnabled);
    drawer.autoScrapeBusy = false;
    // Invalidate cached settings so the Schedule surface doesn't keep showing
    // stale per-artist inclusion after the drawer writes autoScrapePerArtist.
    state.settings = null;
  } catch (error) {
    drawer.autoScrapeEnabled = prior;
    drawer.autoScrapeBusy = false;
    drawer.autoScrapeError = error.message || String(error);
  }
  _render();
}

async function submitArtistDrawer() {
  const state = _state();
  const d = deps();
  const drawer = state.artistDrawer;
  if (!drawer || drawer.busy) return;
  const payload = buildAccountPayload(drawer.draft, drawer.existing);
  if (!payload.name.trim()) {
    drawer.error = 'Give the artist a name.';
    _render();
    return;
  }
  drawer.busy = true;
  drawer.error = null;
  _render();
  try {
    if (drawer.mode === 'add') {
      const { account } = await createAccount(payload);
      await d.refreshWorkspace();
      state.activeArtistId = account.id;
      state.route = 'today';
      showToast('success', `Added “${account.name}”.`);
      state.artistDrawer = null;
      await d.loadRouteData();
    } else {
      await updateAccount(payload);
      await d.refreshWorkspace();
      showToast('success', `Saved “${payload.name}”.`);
      state.artistDrawer = null;
      await d.loadRouteData();
    }
    d.persistState();
    _render();
  } catch (error) {
    drawer.busy = false;
    drawer.error = error.message || String(error);
    _render();
  }
}

function _typedNameMatches(drawer) {
  const name = String((drawer.existing && drawer.existing.name) || '').trim().toLowerCase();
  const typed = String(drawer.removeTyped || '').trim().toLowerCase();
  return !!name && typed === name;
}

async function confirmRemoveArtist() {
  const state = _state();
  const d = deps();
  const drawer = state.artistDrawer;
  if (!drawer || drawer.mode !== 'edit' || !drawer.accountId || drawer.busy) return;
  // The alert's Remove is disabled until the name is typed; a synthetic or
  // stale click is refused here too.
  if (!_typedNameMatches(drawer)) {
    drawer.error = 'Type the artist’s name exactly to remove them.';
    _render();
    return;
  }
  drawer.busy = true;
  drawer.error = null;
  _render();
  try {
    const removedId = drawer.accountId;
    await removeAccount(removedId);
    // The artist's pins on this Mac go with them (listed in the alert).
    try { removePinsFor(removedId); } catch (_) { /* per-Mac bookmarks only */ }
    const removedName = drawer.existing ? drawer.existing.name : 'Artist';
    await d.refreshWorkspace();
    if (state.activeArtistId === removedId) {
      state.activeArtistId = state.workspace?.activeArtistId || null;
      state.route = state.activeArtistId ? 'today' : 'roster';
    }
    showToast('success', `Removed “${removedName}” from this Mac.`);
    state.artistDrawer = null;
    await d.loadRouteData();
    d.persistState();
    _render();
  } catch (error) {
    drawer.busy = false;
    drawer.error = error.message || String(error);
    _render();
  }
}

async function runSessionAction(action, platformKey) {
  const state = _state();
  const drawer = state.artistDrawer;
  if (!drawer) return;
  // Sessions are platform-scoped — one saved login per platform covers every
  // artist — so pass null and let the main-process handlers resolve the
  // shared path.
  drawer.sessionState[platformKey] = {
    busy: action === 'artist-session-check' ? 'Checking'
      : action === 'artist-session-login' ? 'Signing in'
        : 'Signing out',
  };
  _render();
  try {
    if (action === 'artist-session-check') {
      const result = await checkSession(platformKey, null);
      drawer.sessionState[platformKey] = { checked: true, valid: !!result.valid, checkedAt: new Date().toISOString() };
    } else if (action === 'artist-session-login') {
      await loginSession(platformKey, null);
      const result = await checkSession(platformKey, null);
      drawer.sessionState[platformKey] = { checked: true, valid: !!result.valid, checkedAt: new Date().toISOString() };
      state.sessions = await loadSessionInventory().catch(() => state.sessions);
    } else {
      await performSessionLogout(platformKey, drawer);
    }
  } catch (error) {
    drawer.sessionState[platformKey] = { error: error.message || String(error) };
  }
  _render();
}

// IG-3 — a logout on a shared platform session is refused by the backend with
// a typed `{ shared:true, message }`. The renderer does NOT mark the platform
// disconnected; it surfaces the message and asks before re-invoking logout
// with `{ confirmShared: true }`.
export async function performSessionLogout(platformKey, drawer) {
  const state = _state();
  const result = await logoutSession(platformKey, null);
  if (!result || result.shared !== true) {
    drawer.sessionState[platformKey] = { checked: true, valid: false, checkedAt: new Date().toISOString() };
    state.sessions = await loadSessionInventory().catch(() => state.sessions);
    return;
  }

  const message = result.message
    || 'This login is shared across every artist on this platform.';
  drawer.sessionState[platformKey] = { shared: true, message };
  _render();

  const proceed = await confirmModal({
    title: 'Shared sign-in',
    message: `${message}\n\nSign it out for every artist on this platform anyway?`,
    confirmLabel: 'Sign out for all artists',
    cancelLabel: 'Cancel',
    tone: 'danger',
  });
  if (!proceed) return;

  const confirmed = await logoutSession(platformKey, null, { confirmShared: true });
  if (confirmed && confirmed.shared === true) {
    drawer.sessionState[platformKey] = { shared: true, message: confirmed.message || message };
    return;
  }
  drawer.sessionState[platformKey] = { checked: true, valid: false, checkedAt: new Date().toISOString() };
  state.sessions = await loadSessionInventory().catch(() => state.sessions);
}

function _historyAccount(drawer, key) {
  const h = drawer && drawer.history && drawer.history.data;
  return h && Array.isArray(h.accounts) ? h.accounts.find((a) => a.platformKey === key) || null : null;
}

function _personaName(drawer, id) {
  const h = drawer && drawer.history && drawer.history.data;
  const p = h && Array.isArray(h.personas) ? h.personas.find((x) => x.id === id) : null;
  return p ? p.name : 'no name';
}

// "Move to…" and its Undo. Everything the Undo needs (the artist, the account,
// the persona it came from and both names) is captured when the move is made:
// the toast lives 10 seconds, and in that time the owner may close this sheet
// or open another artist's. The Undo always acts on the artist it was made for
// and never re-reads whichever sheet happens to be open (fix round
// 2026-09-25 optimize-16 w1e: it used to, and could file Elias's persona onto
// Delia's account). The backend also refuses a persona from another artist.
async function _applyMove({ accountId, key, personaId }) {
  const res = await moveAccountToPersona(accountId, key, personaId);
  if (!res.ok) showToast('error', res.error || 'Couldn’t move that account.');
  return res.ok;
}

async function _refreshIfOpen(accountId) {
  const drawer = _state().artistDrawer;
  if (drawer && drawer.accountId === accountId) await _loadHistoryInto(drawer);
  else _render();
}

async function movePersona(key, personaId) {
  const state = _state();
  const drawer = state.artistDrawer;
  if (!drawer || !drawer.accountId || !key) return;
  const accountId = drawer.accountId;
  const artistName = (drawer.existing && drawer.existing.name) || (drawer.draft && drawer.draft.name) || '';
  const acct = _historyAccount(drawer, key);
  const fromId = acct ? acct.personaId : null;
  const toName = _personaName(drawer, personaId);
  const fromName = _personaName(drawer, fromId);
  const label = `${_platformName(key)}${acct && acct.handle ? ` · ${acct.handle}` : ''}`;
  drawer.menuKey = null;
  if (!(await _applyMove({ accountId, key, personaId }))) { _render(); return; }
  const undo = async () => {
    if (!(await _applyMove({ accountId, key, personaId: fromId }))) { _render(); return; }
    const open = _state().artistDrawer;
    const whose = open && open.accountId === accountId ? '' : (artistName ? ` (${artistName})` : '');
    showToast('info', `Moved ${label}${whose} back to ${fromName}.`);
    await _refreshIfOpen(accountId);
  };
  showToast('success', `Moved ${label} to ${toName}.`, {
    duration: UNDO_MS,
    action: { label: 'Undo', onClick: () => { undo(); } },
  });
  await _refreshIfOpen(accountId);
}

// The merge's two-step confirm (fix16 mop-up merge-move-r1-5, C8): preview →
// on a "different readings for the same days" refusal, the choice the refusal
// names by its label → re-preview with keepTarget → the merge confirm (which
// then says what is set aside) → the merge. Resolves { pv, res } on success,
// null when cancelled or refused (the refusal is toasted). `io` replaces the
// modal and the two IPC calls (tests drive the sequence with it).
const MERGE_IO = { confirmModal, previewMerge, runMerge };
export async function mergeArtistFlow(fromId, toId, io = {}) {
  const { confirmModal, previewMerge, runMerge } = { ...MERGE_IO, ...io };
  // io.firstPreview: an answer the caller already has (no second count).
  let pv = io.firstPreview || await previewMerge(fromId, toId);
  let keepTarget = false;
  if (!pv.ok && pv.canKeepTarget && pv.keepTargetLabel) {
    // The refusal names this choice by its label, so the choice is offered
    // right here under that same label.
    const keep = await confirmModal({
      title: 'Different readings for the same days',
      message: pv.error,
      confirmLabel: pv.keepTargetLabel,
      cancelLabel: pv.leaveBothLabel || 'Leave both as they are',
    });
    if (!keep) return null;
    keepTarget = true;
    pv = await previewMerge(fromId, toId, { keepTarget: true });
  }
  if (!pv.ok) { showToast('error', pv.error); return null; }
  const ok = await confirmModal({
    title: `Merge ${pv.from.name} into ${pv.to.name}?`,
    message: mergePreviewMessage(pv, { keepTarget }),
    confirmLabel: 'Merge artists',
    cancelLabel: 'Cancel',
  });
  if (!ok) return null;
  const res = await runMerge(fromId, toId, pv.planKey, { keepTarget });
  if (!res.ok) { showToast(res.blocked ? 'info' : 'error', res.error); return null; }
  return { pv, res };
}

let _mergeBusy = false;

async function _mergeArtist(state, drawer, fromId, toId) {
    let pv = await previewMerge(fromId, toId);
    if (!pv.ok && pv.code === 'collision' && pv.canKeepTarget) {
      // Different readings for the same days: the owner picks which to keep.
      const other = (Array.isArray(drawer.toolArtists) ? drawer.toolArtists : []).find((a) => a.id === toId);
      const out = await openMergeChoiceSheet({
        fromId, toId,
        fromName: (drawer.existing && drawer.existing.name) || (drawer.draft && drawer.draft.name) || '',
        toName: (other && other.name) || '',
        refusal: pv,
        // The sheet stays open through the write and re-counts on a stale plan.
        apply: async (seen) => {
          // The role can flip to reader while the sheet is open; re-check before writing.
          if (!canWriteOwnerData(state)) return { ok: false, blocked: true };
          return applyMergePreview(seen);
        },
      });
      if (!out) return;
      const res = out.applied;
      if (res && res.blocked) { showToast('info', 'This Mac is read-only now. Nothing changed.'); return; }
      if (!res || !res.ok) { showToast('error', ownerToolOutcome(res, { failed: 'Couldn’t merge these artists. Nothing changed.' }).text); return; }
      return _mergeDone(state, out.pv, res, fromId, toId);
    }
    // Every other answer goes through the two-step confirm (mergeArtistFlow):
    // a plain merge, or a keep-target offer the sheet does not take. The role
    // can flip to reader while a confirm is open; re-check before writing.
    const done = await mergeArtistFlow(fromId, toId, {
      firstPreview: pv,
      runMerge: async (f, t, k, o) => (canWriteOwnerData(state)
        ? runMerge(f, t, k, o)
        : { ok: false, blocked: true, error: 'This Mac is read-only now. Nothing changed.' }),
    });
    if (!done) return;
    return _mergeDone(state, done.pv, done.res, fromId, toId);
}

async function _mergeDone(state, pv, res, fromId, toId) {
    const o = _toolOutcomeToast(res, `Merged ${pv.from.name} into ${pv.to.name}.`);
    if (o.applied && state.activeArtistId === fromId) state.activeArtistId = toId;
    await _afterTool(null);
}

export const artistWindowActions = {
  'ah-move-artist': async (target, _ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const state = _state();
    const drawer = state.artistDrawer;
    const key = target && target.dataset ? target.dataset.platform : null;
    const toId = target && target.dataset ? target.dataset.toId : null;
    if (!drawer || !drawer.accountId || !key || !toId || !canWriteOwnerData(state)) return;
    const fromId = drawer.accountId;
    drawer.menuKey = null;
    _render();
    const acct = _historyAccount(drawer, key);
    const label = `${_platformName(key)}${acct && acct.handle ? ` · ${acct.handle}` : ''}`;
    const pv = await previewMove(fromId, toId, key);
    if (!pv.ok) { showToast('error', pv.error); return; }
    const ok = await confirmModal({
      title: `Move ${label} to ${pv.to.name}?`,
      message: movePreviewMessage(pv, label),
      confirmLabel: 'Move account',
      cancelLabel: 'Cancel',
    });
    if (!ok) return;
    const res = await runMove(fromId, toId, key, pv.planKey);
    if (!res.ok) { showToast('error', ownerToolOutcome(res, { failed: res.error }).text); return; }
    _toolOutcomeToast(res, `Moved ${label} to ${pv.to.name}.`);
    await _afterTool(fromId);
  },
  'ah-merge-artist': async (target, _ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const state = _state();
    const drawer = state.artistDrawer;
    const toId = target && target.dataset ? target.dataset.toId : null;
    if (!drawer || !drawer.accountId || !toId || !canWriteOwnerData(state)) return;
    if (_mergeBusy) return; // a second click while the first merge is open does nothing
    _mergeBusy = true;
    try {
      await _mergeArtist(state, drawer, drawer.accountId, toId);
    } finally { _mergeBusy = false; }
  },
  'ah-tool-undo': async (target, _ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const token = target && target.dataset ? target.dataset.token : null;
    if (!token || !canWriteOwnerData(_state())) return;
    const ok = await confirmModal({
      title: 'Undo this change?',
      message: 'Puts every moved row and the artist list back exactly as they were. A backup is taken first.',
      confirmLabel: 'Undo',
      cancelLabel: 'Cancel',
    });
    if (!ok) return;
    await _runUndo(token);
  },
  'open-add-artist': async (target) => { await openArtistDrawer({ mode: 'add', trigger: target || null }); },
  'open-edit-artist': async (target) => {
    const state = _state();
    const id = (target && target.dataset && target.dataset.artistId) || state.activeArtistId;
    if (!id) return;
    await openArtistDrawer({ mode: 'edit', accountId: id, trigger: target || null });
  },
  'artist-drawer-close': () => {
    const state = _state();
    // Never dismiss while a save/remove is in flight.
    if (state.artistDrawer && state.artistDrawer.busy) return;
    state.artistDrawer = null;
    _render();
  },
  'artist-drawer-field': (target) => {
    const state = _state();
    if (!state.artistDrawer) return;
    const field = target.dataset.field;
    const value = target.value ?? '';
    const { draft } = state.artistDrawer;
    if (field === 'name') {
      draft.name = value;
    } else if (field === 'platform-username' || field === 'platform-url') {
      const key = target.dataset.platform;
      if (!key) return;
      if (!draft.platforms[key]) draft.platforms[key] = { enabled: false, username: '', url: '' };
      if (field === 'platform-username') draft.platforms[key].username = value;
      else draft.platforms[key].url = value;
    }
    // Silent on `input`: never re-render while the user is typing.
  },
  // The sheet's "Add account" form (w1e) adds the chosen platform and handle;
  // a bare button with data-base still adds an empty row for that platform.
  'artist-drawer-add-compound': (target, _ctx, eventType) => {
    const state = _state();
    if (!state.artistDrawer) return;
    if (eventType && eventType !== 'click') return;
    if (state.artistDrawer.adding) { _addFromForm(state.artistDrawer); return; }
    const base = target.dataset.base;
    if (!base) return;
    const { draft } = state.artistDrawer;
    const key = nextCompoundKey(base, Object.keys(draft.platforms || {}));
    if (!draft.platforms) draft.platforms = {};
    draft.platforms[key] = { enabled: true, username: '', url: '' };
    _render();
    focusCompoundInput(key);
  },
  'artist-drawer-remove-platform': (target) => {
    const state = _state();
    if (!state.artistDrawer) return;
    const key = target.dataset.platform;
    if (!key) return;
    const { draft } = state.artistDrawer;
    // An account that exists on this Mac is only ever STOPPED here (history
    // kept); a row that was only added in this sheet is simply dropped.
    const onMac = !!(state.artistDrawer.existing && state.artistDrawer.existing.platforms
      && state.artistDrawer.existing.platforms[key]);
    if (draft.platforms && draft.platforms[key]) {
      if (onMac) draft.platforms[key].enabled = false;
      else if (BASE_PLATFORMS.includes(key)) draft.platforms[key] = { enabled: false, username: '', url: '' };
      else delete draft.platforms[key];
      if (state.artistDrawer.sessionState) delete state.artistDrawer.sessionState[key];
    }
    if (state.artistDrawer.editKey === key) state.artistDrawer.editKey = null;
    _render();
  },
  'artist-drawer-toggle-auto-scrape': async (target, _ctx, eventType) => {
    const state = _state();
    if (!state.artistDrawer || eventType !== 'change') return;
    await toggleAutoScrape(!!target.checked);
  },
  'artist-drawer-submit': async () => {
    if (!_state().artistDrawer) return;
    await submitArtistDrawer();
  },
  // Done keeps; it saves only when the draft changed.
  'ah-done': async (target, _ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const state = _state();
    const drawer = state.artistDrawer;
    if (!drawer || drawer.busy) return;
    if (draftIsDirty(drawer)) { await submitArtistDrawer(); return; }
    state.artistDrawer = null;
    _render();
  },
  'artist-drawer-remove-cancel': () => {
    const state = _state();
    if (!state.artistDrawer) return;
    state.artistDrawer.confirmRemove = false;
    state.artistDrawer.removeTyped = '';
    state.artistDrawer.error = null;
    _render();
  },
  'artist-drawer-remove-confirm': async () => {
    if (!_state().artistDrawer) return;
    await confirmRemoveArtist();
  },
  'artist-session-check': async (target) => { await _session('artist-session-check', target); },
  'artist-session-login': async (target) => { await _session('artist-session-login', target); },
  'artist-session-logout': async (target) => { await _session('artist-session-logout', target); },

  'ah-history-retry': async (target, _ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const drawer = _state().artistDrawer;
    if (!drawer) return;
    drawer.history = { status: 'loading', data: null };
    _render();
    await _loadHistoryInto(drawer);
  },

  'ah-move-persona': async (target, _ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const key = target && target.dataset ? target.dataset.platform : null;
    const personaId = target && target.dataset ? target.dataset.personaId : null;
    if (!key || !personaId) return;
    await movePersona(key, personaId);
  },

  'ah-hide-span': async (target, _ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const drawer = _state().artistDrawer;
    const ds = target && target.dataset ? target.dataset : {};
    if (!drawer || !drawer.accountId || !ds.platform || !ds.from || !ds.to) return;
    drawer.spanBusy = ds.platform;
    _render();
    const res = await hideSpanOnCharts(drawer.accountId, { platformKey: ds.platform, fromDay: ds.from, toDay: ds.to });
    drawer.spanBusy = null;
    if (!res.ok) {
      showToast('error', res.error || 'Couldn’t hide that span.');
      _render();
      return;
    }
    showToast('success', 'Hidden on charts. Every reading is still on this Mac.');
    await _loadHistoryInto(drawer);
  },

  'ah-show-span': async (target, _ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const drawer = _state().artistDrawer;
    const ds = target && target.dataset ? target.dataset : {};
    if (!drawer || !drawer.accountId || !ds.spanId) return;
    drawer.spanBusy = ds.platform || null;
    _render();
    const res = await showSpanOnCharts(drawer.accountId, ds.spanId);
    drawer.spanBusy = null;
    if (!res.ok) {
      showToast('error', res.error || 'Couldn’t show that span again.');
      _render();
      return;
    }
    showToast('success', 'Shown on charts again.');
    await _loadHistoryInto(drawer);
  },

  'ah-delete-history': async (target, _ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const state = _state();
    const d = deps();
    const drawer = state.artistDrawer;
    const key = target && target.dataset ? target.dataset.platform : null;
    if (!drawer || !drawer.accountId || !key) return;
    drawer.menuKey = null;
    _render();
    const acct = _historyAccount(drawer, key);
    const label = `${_platformName(key)}${acct && acct.handle ? ` · ${acct.handle}` : ''}`;
    const counts = [];
    if (acct && acct.readings) counts.push(`${fmtCount(acct.readings)} reading${acct.readings === 1 ? '' : 's'}`);
    if (acct && acct.posts) counts.push(`${fmtCount(acct.posts)} ${acct.postsNoun === 'tracks' ? 'track' : 'post'}${acct.posts === 1 ? '' : 's'} with their comments`);
    const what = counts.length ? counts.join(' and ') : 'everything this Mac holds for it';
    const ok = await confirmModal({
      title: `Delete ${label}’s history?`,
      message: `This deletes ${what} on this Mac and stops tracking the account. It can’t be undone. The artist’s other accounts are not touched.`,
      confirmLabel: 'Delete history',
      cancelLabel: 'Cancel',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      const res = await window.api.accounts.deletePlatform(drawer.accountId, key);
      if (!res || res.error) throw new Error((res && res.error) || 'Couldn’t delete that history.');
      await d.refreshWorkspace();
      const fresh = await getAccountById(drawer.accountId).catch(() => null);
      if (state.artistDrawer === drawer) {
        if (fresh) {
          drawer.existing = fresh;
          // Keep the owner's other unsaved edits; drop only this account.
          if (drawer.draft && drawer.draft.platforms) delete drawer.draft.platforms[key];
          if (BASE_PLATFORMS.includes(key)) drawer.draft.platforms[key] = { enabled: false, username: '', url: '' };
        }
      }
      showToast('success', `Deleted ${label}’s history.`);
      await _loadHistoryInto(drawer);
    } catch (error) {
      showToast('error', error.message || 'Couldn’t delete that history.');
      _render();
    }
  },

  'ah-persona-save': async (target, _ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const drawer = _state().artistDrawer;
    const pe = drawer && drawer.personaEdit;
    if (!drawer || !pe || !drawer.accountId) return;
    const name = String(pe.value || '').trim();
    if (!name) { showToast('error', 'Give the name some text.'); return; }
    try {
      const res = pe.id ? await updatePersona(drawer.accountId, pe.id, { name }) : await createPersona(drawer.accountId, name, false);
      if (!res || res.error) throw new Error((res && res.error) || 'Couldn’t save that name.');
      drawer.personaEdit = null;
      await _loadHistoryInto(drawer);
    } catch (error) {
      showToast('error', error.message || 'Couldn’t save that name.');
    }
  },
};

// The sheet's "Add account" form: the chosen platform and handle become a
// draft row (saved with Done), as a base key or the next compound key.
function _addFromForm(drawer) {
  if (!drawer || !drawer.adding) return;
  const base = BASE_PLATFORMS.includes(drawer.adding.base) ? drawer.adding.base : 'instagram';
  const username = String(drawer.adding.username || '').trim();
  const draft = drawer.draft;
  const baseCfg = draft.platforms[base];
  const key = baseCfg && (baseCfg.enabled || baseCfg.username) ? nextCompoundKey(base, Object.keys(draft.platforms || {})) : base;
  draft.platforms[key] = { enabled: true, username, url: '' };
  drawer.adding = null;
  _render();
  if (!username) focusCompoundInput(key);
}

async function _session(action, target) {
  if (!_state().artistDrawer) return;
  const key = target && target.dataset ? target.dataset.platform : null;
  if (!key) return;
  await runSessionAction(action, key);
}

/**
 * installArtistWindowActions({ state, render, refreshWorkspace, loadRouteData, persistState })
 * — once, from app.js. Idempotent: a second call only refreshes the deps.
 */
let _registered = false;
// Review 9 F2: the Undo path, exported for tests.
export { _runUndo as runArtistToolUndo };

export function installArtistWindowActions(d) {
  _deps = d;
  if (_registered) return;
  _registered = true;
  registerActions(artistWindowActions);
}
