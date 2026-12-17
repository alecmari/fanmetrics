// screens/status/handlers.js — the Status route loader and delegated actions
// (1.6 B5, 2026-09-30).
//
// ctx === state (the shared app state object app.js passes to every action).
//
//   load(state)            read the one `status:load` channel, the Team sync
//                          hook and the two keep-running switches, in parallel.
//                          Every read resolves; a failed status read keeps the
//                          last good answer on screen (with a one-line error),
//                          never a blank page. Publishes `state.statusRed` for
//                          the sidebar's dot.
//   status-recheck         "Check again": reload.
//   status-run             a row's in-place fix (data-run): back up now, show
//                          storage, sync the sheet, check for / install an
//                          update. One at a time; the button is disabled while
//                          it runs; one toast says how it went.
//   status-detail          open / close a row's detail below it (Captures:
//                          its accounts by state). Kept across re-reads.
//   status-toggle-notify   the "When a row turns red" switch (settings key
//                          statusNotifyEnabled, default ON).
//   status-backups-*       the Backups sheet (owner 2026-09-30): open (reads
//                          backup:list), pick a copy, cancel, restore (the
//                          confirm panel's button; main relaunches the app),
//                          close; status-toggle-nightly flips nightlyBackups.
//   status-storage-*       the Storage sheet (2026-10-01): open (fresh scan =
//                          a fresh plan; nothing is switched on until the owner
//                          picks), pick a kind, show its list, confirm, run (to
//                          the Trash), cancel, rescan. load() never walks: it
//                          reads main's last answer (the Disk row's census walk
//                          is the same walk), and "Measure…" walks on request.
//   status-diag-*          the Diagnostics sheet: open (preview), show the log
//                          excerpt, save (main's save dialog).
//                          status-tools-close closes either.
// Navigation fixes (Open Connections, Change times, Reconnect, Set up in
// Settings › Account) are plain `open-artist-at` buttons, handled globally.
import { registerActions } from '../../core/events.js';
import { showToast } from '../../core/toast.js';
import {
  loadStatusRaw, statusIsRed, runStatusFix, setStatusNotify, STATUS_RUNS,
  loadBackupList, restoreBackup, setNightlyBackups,
  runReleaseHold, runResetPartition, recoveryMessage,
} from '../../adapters/status-adapter.js';
import {
  loadSyncSafety, runShrinkKeep, runShrinkAccept, runPublishAnyway, runApplyDeclined, runCrosscheck,
  partitionLabel, safetyResultMessage, pickPreApplyCopy, isSafePartition, isSafeKey,
} from '../../adapters/sync-safety-adapter.js';
import { loadStatusSyncWithEdition } from '../../adapters/status-sync-adapter.js';
import { loadKeepRunning } from '../../adapters/app-presence-adapter.js';
import { scanStorage, runCleanup, previewDiagnostics, exportDiagnostics } from './tools-adapter.js';
import { installDialogFocusTrap, focusFirstIn } from '../../components/dialog-focus.js';

// The Status sheets (Backups, Storage, Diagnostics) keep the shared dialog
// keyboard floor (components/dialog-focus.js): focus moves IN on open, Tab
// stays inside, Escape (app.js's Status rung → statusEscape below) steps out.
installDialogFocusTrap('.sta-sheet');
const SHEET = '.sta-sheet';

/** Breathing room (px) kept between a revealed block and the sheet's edge. */
export const SHEET_REVEAL_PAD = 16;

/**
 * Bring `el`'s whole block (its confirm panel when it sits in one, else the
 * element) inside the scrolling sheet it lives in (esc-link rev2 M1): a
 * focused control must never sit below the sheet's visible edge. Only the
 * sheet scrolls (instantly — the confirm appeared in place, nothing moves
 * but the sheet's own content); the page behind never does. Returns the
 * sheet's new scrollTop, or null when nothing needed to move.
 */
export function revealInSheet(el, sheetSelector = SHEET) {
  if (!el || typeof el.closest !== 'function') return null;
  const sheet = el.closest(sheetSelector);
  if (!sheet || typeof sheet.getBoundingClientRect !== 'function') return null;
  const block = el.closest('.sta-confirm, .sta-nconfirm, [role="alert"]') || el;
  const s = sheet.getBoundingClientRect();
  const b = block.getBoundingClientRect();
  const view = Math.max(0, s.bottom - s.top);
  let delta = 0;
  if (b.bottom > s.bottom - SHEET_REVEAL_PAD) delta = b.bottom - s.bottom + SHEET_REVEAL_PAD;
  // Never push the block's own top (or the focused control) out of view: a
  // block taller than the sheet keeps its top edge visible instead.
  if (b.top - delta < s.top + SHEET_REVEAL_PAD) delta = b.top - s.top - SHEET_REVEAL_PAD;
  const r = el.getBoundingClientRect();
  if (r.bottom - delta > s.bottom && view > 0) delta = r.bottom - s.bottom + SHEET_REVEAL_PAD;
  if (Math.abs(delta) < 1) return null;
  sheet.scrollTop = Math.max(0, (sheet.scrollTop || 0) + delta);
  return sheet.scrollTop;
}

/** Focus `selector` once the repaint this action caused has landed. */
function _focusAfterPaint(selector) {
  if (typeof document === 'undefined' || !selector) return;
  const apply = () => {
    try {
      const el = document.querySelector(selector);
      if (el && typeof el.focus === 'function') {
        el.focus({ preventScroll: true });
        revealInSheet(el);
      }
    } catch (_) { /* selector unmatched — leave focus alone */ }
  };
  // The Storage sheet is `data-scroll-preserve`: app.js replays its
  // pre-render scrollTop two frames after the commit, which would pull the
  // confirm back below the edge. Reveal once more right after that replay,
  // in the same frame and before it paints (no visible dip): the replay's
  // second frame is queued from its first, which runs before `apply`, so a
  // frame queued from `apply` lands after it.
  const again = () => {
    try {
      const a = document.activeElement;
      if (a && typeof a.matches === 'function' && a.matches(selector)) revealInSheet(a);
    } catch (_) { /* gone */ }
  };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => { apply(); requestAnimationFrame(again); });
  } else apply();
}

function _role(state) { return state && state.collectRole === 'reader' ? 'reader' : 'writer'; }

function _repaint(ctx) {
  if (typeof ctx._render === 'function') return ctx._render();
  return undefined;
}

/** Route loader. */
export async function load(state) {
  const prev = state.statusData && state.statusData.raw ? state.statusData : null;
  state.statusData = { ...(prev || {}), loading: true, error: '' };
  const role = _role(state);
  // One edition read answers both the Team sync row and the hold / partition
  // notices (fix16 w-ui), both through status-sync-adapter.js.
  const [res, se, keep, safety] = await Promise.all([
    loadStatusRaw(role),
    loadStatusSyncWithEdition().catch(() => ({ sync: { state: 'not_set_up' }, edition: null })),
    loadKeepRunning().catch(() => null),
    // 1.8.3: the team's flags + the cached count check (never forces a run).
    loadSyncSafety().catch(() => null),
  ]);
  const { sync, edition } = se;
  const raw = res.ok ? res.raw : (prev ? prev.raw : null);
  const cur = state.statusData || {};
  const sheet = cur.sheet || null;
  state.statusData = {
    loading: false, raw, sync, keep, edition, error: res.ok ? '' : res.error, at: Date.now(), sheet,
    syncConfirm: cur.syncConfirm || null, syncBusy: cur.syncBusy || null,
    undoPick: cur.undoPick || null, safety,
    open: cur.open || null,
  };
  // The topbar dot reads the same answer (app.js).
  if (safety) state.syncSafety = safety;
  if (raw) state.statusRed = statusIsRed(raw, role);
  _scan(state, 'cached'); // never walks: the last answer, or "—" with Measure…
}

// ── housekeeping tools (state.statusTools) ──────────────────────────────────

function _tools(ctx, patch) {
  ctx.statusTools = { ...(ctx.statusTools || {}), ...patch };
  return _repaint(ctx);
}
function _toolSheet(ctx, patch) {
  const cur = ctx.statusTools && ctx.statusTools.sheet;
  return _tools(ctx, { sheet: patch === null ? null : { ...(cur || {}), ...patch } });
}

// Scans share by kind: a second caller of the same kind waits for the same
// answer, and a fresh request after a cached/plain one asks again, so the
// preview is always exactly what a cleanup would move.
// mode: 'cached' (main's last answer, never walks) | 'fresh' (a new walk + plan).
const _scanPending = { cached: null, fresh: null };
async function _scan(ctx, mode) {
  const kind = mode === 'cached' ? 'cached' : 'fresh';
  if (_scanPending[kind]) return _scanPending[kind];
  if (kind === 'fresh') ctx.statusTools = { ...(ctx.statusTools || {}), scanning: true };
  const job = scanStorage(kind === 'cached' ? { cached: true } : { fresh: true });
  _scanPending[kind] = job;
  let r;
  try { r = await job; } finally { _scanPending[kind] = null; }
  const prev = ctx.statusTools || {};
  // A cached miss keeps what is on screen; a failed fresh scan clears the plan.
  const scan = r.ok ? r : (kind === 'fresh' ? null : prev.scan || null);
  ctx.statusTools = { ...prev, scanning: kind === 'fresh' ? false : prev.scanning === true, scan, scanCode: r.ok ? '' : (r.code || '') };
  _repaint(ctx);
  return r;
}

const _cleanableKeys = (scan) => (scan && Array.isArray(scan.categories) ? scan.categories : [])
  .filter((c) => c && c.cleanable && c.cleanable.count > 0).map((c) => c.key);

function _rerenderWithLoad(ctx) {
  if (typeof ctx._rerenderWithLoad === 'function') return ctx._rerenderWithLoad();
  return _repaint(ctx);
}

export const actions = {
  'status-recheck': (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    return _rerenderWithLoad(ctx);
  },

  'status-run': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const run = target && target.dataset ? target.dataset.run : null;
    if (!STATUS_RUNS.includes(run)) return;
    if (ctx.statusBusy) return;
    ctx.statusBusy = run;
    if (ctx.statusData) ctx.statusData = { ...ctx.statusData, busy: run };
    _repaint(ctx);
    let res;
    try {
      res = await runStatusFix(run);
    } catch (_) {
      res = { ok: false, message: 'That did not finish.' };
    }
    ctx.statusBusy = null;
    if (res.message) showToast(res.ok ? 'success' : 'error', res.message);
    // Re-read: a fix changes what the row says (a new backup, a synced sheet).
    // A restart-to-update leaves nothing to re-read.
    if (run !== 'install-update' || !res.ok) await _rerenderWithLoad(ctx);
  },

  // A row's detail below it (Captures' accounts). Kept across re-reads.
  'status-detail': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    const key = target && target.dataset ? target.dataset.key : '';
    if (key !== 'captures') return undefined;
    const d = ctx.statusData || {};
    const open = { ...(d.open || {}) };
    // The detail may be open by default (an account stopped), so flip what
    // the control shows, and remember the choice either way.
    const shown = target.getAttribute && target.getAttribute('aria-expanded') === 'true';
    open[key] = !shown;
    ctx.statusData = { ...d, open };
    return _repaint(ctx);
  },

  'status-toggle-notify': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const raw = ctx.statusData && ctx.statusData.raw;
    const current = !raw || !raw.notify || raw.notify.enabled !== false;
    const ok = await setStatusNotify(!current);
    if (!ok) showToast('error', 'Couldn’t save that setting. Try again; if it keeps failing, quit and reopen the app.');
    await _rerenderWithLoad(ctx);
  },
};

function _sheet(ctx, patch) {
  const d = ctx.statusData || {};
  const cur = d.sheet || null;
  ctx.statusData = { ...d, sheet: patch === null ? null : { ...(cur || {}), ...patch } };
  return _repaint(ctx);
}

const CHECK_POLL_MS = 2000;

async function _reloadList(ctx) {
  const list = await loadBackupList();
  const cur = ctx.statusData && ctx.statusData.sheet;
  if (!cur || !cur.open) return;
  _sheet(ctx, { loading: false, list, error: '' });
  // Main is still checking copies in the background: read again for its
  // verdicts while the sheet stays open (never during a restore).
  if (list && list.checking === true && !cur.restoring && !cur.done) {
    clearTimeout(ctx._backupCheckPoll); // one poll at a time, however often the sheet reopens
    ctx._backupCheckPoll = setTimeout(() => {
      ctx._backupCheckPoll = null;
      const now = ctx.statusData && ctx.statusData.sheet;
      if (now && now.open && !now.restoring && !now.done) _reloadList(ctx).catch(() => {});
    }, CHECK_POLL_MS);
  }
}

Object.assign(actions, {
  'status-backups-open': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    // Two doors open this sheet (the Backups row, a migration notice): Escape
    // hands focus back to the one that was used.
    const key = target && target.dataset ? target.dataset.key : '';
    const opener = key && /^[a-z0-9-]+$/.test(key) ? `[data-action="status-backups-open"][data-key="${key}"]` : '';
    _sheet(ctx, { open: true, loading: true, list: null, confirm: null, restoring: false, done: false, error: '', opener });
    focusFirstIn(SHEET);
    await _reloadList(ctx);
  },
  'status-backups-close': (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    const cur = ctx.statusData && ctx.statusData.sheet;
    if (cur && (cur.restoring || cur.done)) return undefined; // a restore owns the screen until relaunch
    return _sheet(ctx, null);
  },
  'status-backups-pick': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    const name = target && target.dataset ? target.dataset.name : null;
    if (!name) return undefined;
    const out = _sheet(ctx, { confirm: name });
    // A restore replaces the library: the safe answer (Cancel) takes focus.
    _focusAfterPaint(`${SHEET} [data-action="status-backups-cancel"]`);
    return out;
  },
  'status-backups-cancel': (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    const cur = ctx.statusData && ctx.statusData.sheet;
    if (cur && cur.restoring) return undefined;
    const asked = cur && cur.confirm;
    const out = _sheet(ctx, { confirm: null });
    _focusAfterPaint(asked ? `[data-action="status-backups-pick"][data-name="${_attr(asked)}"]` : null);
    return out;
  },
  'status-backups-restore': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const cur = ctx.statusData && ctx.statusData.sheet;
    const name = target && target.dataset ? target.dataset.name : null;
    // Only the name the confirm panel is showing can be restored.
    if (!cur || cur.restoring || !name || cur.confirm !== name) return;
    _sheet(ctx, { restoring: true });
    let res;
    try { res = await restoreBackup(name); } catch (_) { res = { ok: false, message: 'The restore did not finish.' }; }
    if (res.ok || res.relaunching) {
      _sheet(ctx, { restoring: false, done: true });
      if (!res.ok) showToast('error', res.message);
      return;
    }
    showToast('error', res.message);
    _sheet(ctx, { restoring: false, confirm: null });
    await _reloadList(ctx);
  },
  'status-toggle-nightly': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const cur = ctx.statusData && ctx.statusData.sheet;
    const list = cur && cur.list && cur.list.ok ? cur.list : null;
    const on = !list || !list.nightly || list.nightly.enabled !== false;
    const ok = await setNightlyBackups(!on);
    if (!ok) showToast('error', 'Couldn’t save that setting. Try again; if it keeps failing, quit and reopen the app.');
    await _reloadList(ctx);
    await _rerenderWithLoad(ctx);
  },
});

Object.assign(actions, {
  'status-storage-open': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    _toolSheet(ctx, { kind: 'storage', selected: [], open: null, confirm: false, running: false, result: null, error: '' });
    focusFirstIn(SHEET);
    // A fresh scan, so the preview is exactly what a cleanup would move.
    // Nothing is switched on: the owner picks what goes.
    const r = await _scan(ctx, 'fresh');
    const sh = ctx.statusTools && ctx.statusTools.sheet;
    if (!sh || sh.kind !== 'storage') return;
    _toolSheet(ctx, r && r.ok ? { selected: [], error: '' } : { error: r && r.code === 'busy' ? 'A cleanup is already running.' : 'The app data could not be measured just now.' });
  },
  'status-storage-rescan': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    _toolSheet(ctx, { error: '', result: null, confirm: false });
    const r = await _scan(ctx, 'fresh');
    if (r && r.ok) _toolSheet(ctx, { selected: [] });
  },
  'status-storage-pick': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    const sh = ctx.statusTools && ctx.statusTools.sheet;
    const key = target && target.dataset ? target.dataset.key : null;
    if (!sh || sh.kind !== 'storage' || sh.running || !key || !_cleanableKeys(ctx.statusTools.scan).includes(key)) return undefined;
    const sel = new Set(sh.selected || []);
    if (sel.has(key)) sel.delete(key); else sel.add(key);
    return _toolSheet(ctx, { selected: [...sel], confirm: false });
  },
  'status-storage-peek': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    const sh = ctx.statusTools && ctx.statusTools.sheet;
    const key = target && target.dataset ? target.dataset.key : null;
    if (!sh || sh.kind !== 'storage' || !key) return undefined;
    return _toolSheet(ctx, { open: sh.open === key ? null : key });
  },
  'status-storage-confirm': (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    const sh = ctx.statusTools && ctx.statusTools.sheet;
    if (!sh || sh.kind !== 'storage' || sh.running || !(sh.selected || []).length) return undefined;
    const out = _toolSheet(ctx, { confirm: true, result: null });
    // Moving to the Trash is the risky answer: Cancel takes focus.
    _focusAfterPaint(`${SHEET} [data-action="status-storage-cancel"]`);
    return out;
  },
  'status-storage-cancel': (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    const sh = ctx.statusTools && ctx.statusTools.sheet;
    if (!sh || sh.running) return undefined;
    const out = _toolSheet(ctx, { confirm: false });
    _focusAfterPaint(`${SHEET} [data-action="status-storage-confirm"]`);
    return out;
  },
  'status-storage-run': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const t = ctx.statusTools || {};
    const sh = t.sheet;
    if (!sh || sh.kind !== 'storage' || sh.running || !sh.confirm || !t.scan) return;
    const keys = (sh.selected || []).filter((k) => _cleanableKeys(t.scan).includes(k));
    if (!keys.length) return;
    _toolSheet(ctx, { running: true });
    let res;
    try { res = await runCleanup(t.scan.planId, keys); } catch (_) { res = { ok: false, message: 'The cleanup did not finish.' }; }
    _toolSheet(ctx, { running: false, confirm: false, result: res.ok ? res.result : null, error: res.ok ? '' : res.message });
    if (res.ok) showToast(res.tone || 'success', res.message);
    // A plan is single-use: measure again for the new figure and a new plan.
    const r = await _scan(ctx, 'fresh');
    if (r && r.ok) _toolSheet(ctx, { selected: [] });
  },
  'status-diag-open': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    _toolSheet(ctx, { kind: 'diag', loading: true, preview: null, saving: false, saved: null, error: '', excerptOpen: false });
    focusFirstIn(SHEET);
    const p = await previewDiagnostics();
    const sh = ctx.statusTools && ctx.statusTools.sheet;
    if (!sh || sh.kind !== 'diag') return;
    _toolSheet(ctx, { loading: false, preview: p, error: p.ok ? '' : 'The diagnostics could not be gathered.' });
  },
  'status-diag-excerpt': (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    const sh = ctx.statusTools && ctx.statusTools.sheet;
    if (!sh || sh.kind !== 'diag') return undefined;
    return _toolSheet(ctx, { excerptOpen: sh.excerptOpen !== true });
  },
  'status-diag-save': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const sh = ctx.statusTools && ctx.statusTools.sheet;
    if (!sh || sh.kind !== 'diag' || sh.saving || !sh.preview || sh.preview.ok !== true) return;
    _toolSheet(ctx, { saving: true, saved: null, error: '' });
    let res;
    try { res = await exportDiagnostics(); } catch (_) { res = { ok: false, message: 'The file could not be saved.' }; }
    if (res.canceled) { _toolSheet(ctx, { saving: false }); return; }
    _toolSheet(ctx, { saving: false, saved: res.ok ? res.message : null, error: res.ok ? '' : res.message });
    if (res.ok) showToast('success', res.message);
  },
  'status-tools-close': (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    const sh = ctx.statusTools && ctx.statusTools.sheet;
    if (sh && (sh.running || sh.saving)) return undefined;
    return _toolSheet(ctx, null);
  },
});

// ── Team sync choices (fix16 w-ui) ──────────────────────────────────────────
//   status-sync-release          "Use the team's data" → asks once more
//   status-sync-reset            "Replace this Mac's copy with the team's" (data-partition) → asks once more
//   status-sync-cancel           closes the question
//   status-sync-release-confirm  window.api.sync.releaseDemotionHold()
//   status-sync-reset-confirm    window.api.sync.resetPartitionFromTeam(partition)
// One at a time; main refuses both while a sweep or an apply runs.

function _syncPatch(ctx, patch) {
  ctx.statusData = { ...(ctx.statusData || {}), ...patch };
  return _repaint(ctx);
}

const _RESET_RE = /^(org|artist:[^\s]+)$/;

async function _runRecovery(ctx, key, call) {
  const d = ctx.statusData || {};
  if (d.syncBusy || d.syncConfirm !== key) return;
  _syncPatch(ctx, { syncBusy: key });
  let res;
  try { res = await call(); } catch (_) { res = { ok: false, error: 'failed' }; }
  showToast(res && res.ok ? 'success' : 'error', recoveryMessage(key === 'hold' ? 'hold' : 'reset', res));
  ctx.statusData = { ...(ctx.statusData || {}), syncBusy: null, syncConfirm: null };
  await _rerenderWithLoad(ctx);
}

Object.assign(actions, {
  'status-sync-release': (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    if (ctx.statusData && ctx.statusData.syncBusy) return undefined;
    const out = _syncPatch(ctx, { syncConfirm: 'hold' });
    _focusAfterPaint('[data-action="status-sync-cancel"]');
    return out;
  },
  'status-sync-reset': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    const p = target && target.dataset ? target.dataset.partition : null;
    if (!p || !_RESET_RE.test(p) || (ctx.statusData && ctx.statusData.syncBusy)) return undefined;
    const out = _syncPatch(ctx, { syncConfirm: `reset:${p}` });
    _focusAfterPaint('[data-action="status-sync-cancel"]');
    return out;
  },
  'status-sync-cancel': (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    if (ctx.statusData && ctx.statusData.syncBusy) return undefined;
    const asked = String((ctx.statusData && ctx.statusData.syncConfirm) || '');
    const out = _syncPatch(ctx, { syncConfirm: null, undoPick: null });
    if (asked) _focusAfterPaint(_syncAskedBy(asked));
    return out;
  },
  'status-sync-release-confirm': (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    return _runRecovery(ctx, 'hold', () => runReleaseHold());
  },
  'status-sync-reset-confirm': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    const p = target && target.dataset ? target.dataset.partition : null;
    // Only the partition the question is showing can be replaced.
    if (!p || !_RESET_RE.test(p)) return undefined;
    return _runRecovery(ctx, `reset:${p}`, () => runResetPartition(p));
  },
});

// ── Safety-net choices (1.8.3) ──────────────────────────────────────────────
//   status-safety-keep            "Keep this Mac's numbers" / "Looks right" (no question: it changes nothing)
//   status-safety-accept[-confirm]   "Use the team's update…"   → window.api.sync.shrinkAccept(partition)
//   status-safety-share[-confirm]    "Share anyway…"            → window.api.sync.publishAnyway(partition)
//   status-safety-declined[-confirm] "Use them now…"            → window.api.sync.applyDeclined(serverKey)
//   status-safety-xcheck          "Compare again"               → window.api.sync.crosscheck({ force:true })
//   status-safety-undo[-confirm]  "Undo this update…"           → backup:list, then backup:restore (Before team update)
// Every call goes through adapters/sync-safety-adapter.js. One at a time.

function _names(ctx) {
  const list = (ctx.workspace && Array.isArray(ctx.workspace.artists)) ? ctx.workspace.artists : [];
  return new Map(list.map((a) => [String(a && a.id), a && typeof a.name === 'string' ? a.name : null]));
}

async function _runSafety(ctx, key, call, kind, p) {
  const d = ctx.statusData || {};
  if (d.syncBusy) return undefined;
  _syncPatch(ctx, { syncBusy: key });
  let res;
  try { res = await call(); } catch (_) { res = { ok: false }; }
  showToast(res && res.ok ? 'success' : 'error', safetyResultMessage(kind, res, p ? partitionLabel(p, _names(ctx)) : ''));
  ctx.statusData = { ...(ctx.statusData || {}), syncBusy: null, syncConfirm: null, undoPick: null };
  return _rerenderWithLoad(ctx);
}

const _pOf = (target) => (target && target.dataset ? target.dataset.partition : null);

// "Ask first" actions share one shape: remember the question, focus Cancel.
function _ask(prefix, valid) {
  return (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    const p = _pOf(target);
    if (!p || !valid(p) || (ctx.statusData && ctx.statusData.syncBusy)) return undefined;
    const out = _syncPatch(ctx, { syncConfirm: `${prefix}:${p}` });
    _focusAfterPaint('[data-action="status-sync-cancel"]');
    return out;
  };
}

// The confirm only runs the question that is showing.
function _confirmed(prefix, valid, run, kind) {
  return (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    const p = _pOf(target);
    if (!p || !valid(p) || !ctx.statusData || ctx.statusData.syncConfirm !== `${prefix}:${p}`) return undefined;
    return _runSafety(ctx, `${prefix}:${p}`, () => run(p), kind, p);
  };
}

Object.assign(actions, {
  'status-safety-keep': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    const p = _pOf(target);
    if (!isSafePartition(p) || (ctx.statusData && ctx.statusData.syncBusy)) return undefined;
    return _runSafety(ctx, `keep:${p}`, () => runShrinkKeep(p), 'keep', p);
  },
  'status-safety-accept': _ask('accept', isSafePartition),
  'status-safety-accept-confirm': _confirmed('accept', isSafePartition, runShrinkAccept, 'accept'),
  'status-safety-share': _ask('share', isSafePartition),
  'status-safety-share-confirm': _confirmed('share', isSafePartition, runPublishAnyway, 'share'),
  'status-safety-declined': _ask('declined', isSafeKey),
  'status-safety-declined-confirm': _confirmed('declined', isSafeKey, runApplyDeclined, 'declined'),
  'status-safety-xcheck': (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    if (ctx.statusData && ctx.statusData.syncBusy) return undefined;
    return _runSafety(ctx, 'xcheck', () => runCrosscheck({ force: true }), 'xcheck', null);
  },
  'status-safety-undo': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    const p = _pOf(target);
    if (!isSafePartition(p) || (ctx.statusData && ctx.statusData.syncBusy)) return undefined;
    const sw = ctx.statusData && ctx.statusData.edition && ctx.statusData.edition.safety
      ? ctx.statusData.edition.safety.shrinkWarnings : [];
    const entry = Array.isArray(sw) ? sw.find((w) => w && w.partition === p) : null;
    const list = await loadBackupList();
    const pick = entry && list && list.ok ? pickPreApplyCopy(list, entry.at) : null;
    if (!pick) {
      showToast('error', 'No copy from before this update was found. Open Backups to choose one.');
      return undefined;
    }
    const out = _syncPatch(ctx, { syncConfirm: `undo:${p}`, undoPick: pick });
    _focusAfterPaint('[data-action="status-sync-cancel"]');
    return out;
  },
  'status-safety-undo-confirm': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    const p = _pOf(target);
    const d = ctx.statusData || {};
    if (!isSafePartition(p) || d.syncBusy || d.syncConfirm !== `undo:${p}` || !d.undoPick) return undefined;
    _syncPatch(ctx, { syncBusy: `undo:${p}` });
    let res;
    try { res = await restoreBackup(d.undoPick.name); } catch (_) { res = { ok: false, message: 'The restore did not finish.' }; }
    showToast(res && res.ok ? 'success' : 'error', (res && res.message) || 'The restore did not finish.');
    // On success the app relaunches: the card stays busy. On failure, put everything back.
    if (res && res.ok) return undefined;
    ctx.statusData = { ...(ctx.statusData || {}), syncBusy: null, syncConfirm: null, undoPick: null };
    return _rerenderWithLoad(ctx);
  },
});

registerActions(actions);

// ── Escape (2026-10-01, owner: "fix the esc") ───────────────────────────────
// app.js owns the one Escape ladder; its Status rung calls this. Escape steps
// back ONE layer, innermost first, exactly as the matching Cancel / Done does:
//   a confirm inside a sheet → back to the sheet (focus: the button that asked)
//   a sheet                  → closed (focus: the row button that opened it)
//   a Team sync question     → closed (focus: the notice button that asked)
// Never while something runs (a restore, a cleanup, a save, a sync choice):
// Escape is then swallowed, as the disabled buttons are.
// Returns null when Status had nothing open, else { focus: selector|null }.
function _attr(v) {
  const s = String(v == null ? '' : v);
  return (typeof CSS !== 'undefined' && CSS && typeof CSS.escape === 'function') ? CSS.escape(s) : s.replace(/["\\]/g, '\\$&');
}

export function statusEscape(state) {
  if (!state || typeof state !== 'object') return null;
  const t = state.statusTools || null;
  const tsh = t && t.sheet;
  if (tsh) {
    if (tsh.running || tsh.saving) return { focus: null };
    if (tsh.kind === 'storage' && tsh.confirm) {
      state.statusTools = { ...t, sheet: { ...tsh, confirm: false } };
      return { focus: '[data-action="status-storage-confirm"]' };
    }
    state.statusTools = { ...t, sheet: null };
    return { focus: tsh.kind === 'diag' ? '[data-action="status-diag-open"]' : '[data-action="status-storage-open"]' };
  }
  const d = state.statusData || null;
  const sh = d && d.sheet;
  if (sh && sh.open) {
    if (sh.restoring || sh.done) return { focus: null };
    if (sh.confirm) {
      state.statusData = { ...d, sheet: { ...sh, confirm: null } };
      return { focus: `[data-action="status-backups-pick"][data-name="${_attr(sh.confirm)}"]` };
    }
    state.statusData = { ...d, sheet: null };
    return { focus: sh.opener || '[data-action="status-backups-open"]' };
  }
  if (d && d.syncConfirm) {
    if (d.syncBusy) return { focus: null };
    const asked = String(d.syncConfirm);
    state.statusData = { ...d, syncConfirm: null, undoPick: null };
    return { focus: _syncAskedBy(asked) };
  }
  return null;
}

/** The notice button that asked a Team sync question. */
function _syncAskedBy(asked) {
  // 1.8.3: the safety-net questions return focus to the button that asked.
  for (const [pre, act] of [['accept:', 'status-safety-accept'], ['share:', 'status-safety-share'], ['declined:', 'status-safety-declined'], ['undo:', 'status-safety-undo']]) {
    if (asked.startsWith(pre)) return `[data-action="${act}"][data-partition="${_attr(asked.slice(pre.length))}"]`;
  }
  return asked.startsWith('reset:')
    ? `[data-action="status-sync-reset"][data-partition="${_attr(asked.slice(6))}"]`
    : '[data-action="status-sync-release"]';
}
