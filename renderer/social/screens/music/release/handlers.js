// screens/music/release/handlers.js — Release detail delegated actions + loader.
//
// Per-screen handler module for the 3.5 rewire; relocated under Music
// (S5-M4 THE SWAP — Release detail is no longer its own top-level route, it's
// Music's conditional Release pill). Handlers mutate the ONE shared `state`
// object (passed as `ctx` by the central dispatch) and call the shared render
// path via the rerender hook the boot wires onto state — never a second
// render loop (REWIRE-ARCHITECTURE rules 1 & 2).
//
// Controls:
//   - 'open-release'  sets state.currentReleaseId + routes to 'music' with
//                     musicSection='release'. This is the entry point from
//                     the Catalog pill's release rows/cards AND any other
//                     surface's "Top releases" rows (all emit
//                     data-action="open-release" data-release-id=…).
//                     Registering it here routes them through this module;
//                     the registry is consulted BEFORE app.js's legacy
//                     switch, so this overrides the (now-removed) old app.js
//                     'open-release' branch — exactly the pattern post-detail
//                     used for 'open-post-detail'.
//
// 'music-section-set' (the back-link → Catalog pill) and 'open-import' (the
// Import CSV button) are GLOBAL actions registered elsewhere (screens/music/
// handlers.js and app.js respectively) — this page reuses them.
//
// Chart controls on the "Streams over time by platform" chart (the three asks),
// ported 1:1 from the trends screen's proven mechanics (screens/trends/
// handlers.js):
//   - 'release-detail-set-range'      date-range pills (30d/90d/1y/All; 0 = All),
//                                     persisted to sa_release_range (mirrors
//                                     trends' 'trends-set-range' → sa_trends_range).
//   - 'release-detail-toggle-platform' add/remove a platformKey from the hidden
//                                     Set (mirrors 'trends-toggle-platform').
// Both mutate the per-screen UI state on state.releaseDetail (NOT the page VM on
// state.releaseDetailPage) then re-render via _rerenderWithLoad so the adapter
// re-windows / re-thins / re-filters the chart on the next load.
import { loadReleaseDetailVM, RANGE_OPTIONS, nextReleaseTableSort } from './adapter.js';
import { isSheetHostOpen } from '../../../components/sheet-host.js';
import { topLayer, hasModalLayer } from '../../../core/focus-layers.js';
import { confirmModal, showToast } from '../../../core/toast.js';
import { addPin, removePin } from '../../../adapters/pins-adapter.js';
// 1.9 Plan D Releases Task 10: the screen's undo goes on the one shared stack.
import { pushMusicUndo, pushPinAddedUndo, pushPinRemovedUndo, changedWithoutUndo } from '../undo-entry.js';
import { releasePinned, setMomentumMode } from './page.js';
import { drillTo } from '../../../adapters/drill.js';

const RANGE_VALUES = new Set(RANGE_OPTIONS.map((r) => r.value));

// Attribution v1 (§1.2/§1.3/§11a — BUILD-PLAN reconciliation): the "Campaign
// hashtag for this release" marker is a per-release localStorage scalar, NOT a
// new migration/table (RECONCILE §C1: no `campaigns` table in v1 — the durable
// per-link copy lives in post_release_links.marker, snapshotted at link time).
// Keyed by release id so each release keeps its own marker independently.
function _markerStorageKey(releaseId) {
  return `sa_release_marker:${releaseId}`;
}
function _loadStoredMarker(releaseId) {
  try {
    return (typeof localStorage !== 'undefined' && localStorage.getItem(_markerStorageKey(releaseId))) || '';
  } catch (_) { return ''; }
}
function _storeMarker(releaseId, value) {
  try {
    if (typeof localStorage === 'undefined') return;
    if (value) localStorage.setItem(_markerStorageKey(releaseId), value);
    else localStorage.removeItem(_markerStorageKey(releaseId));
  } catch (_) { /* ignore */ }
}

// Ensure the per-screen UI state container exists. app.js nulls state.releaseDetail
// on route-leave (so range/hidden reset between visits); we lazily re-init it here
// — seeding rangeDays from localStorage (default 0 = All, so the full growth curve
// shows by default but with thinned labels) and a fresh empty hidden Set. This
// mirrors trends' ensureTrendsState (the new-state-key-into-render gotcha is
// avoided because these keys live INSIDE the VM the adapter bakes, not in ctx).
function ensureReleaseDetailUiState(ctx) {
  if (!ctx.releaseDetail || typeof ctx.releaseDetail !== 'object') {
    let rangeDays = 0;
    try {
      if (typeof localStorage !== 'undefined') {
        const saved = Number(localStorage.getItem('sa_release_range'));
        if (RANGE_VALUES.has(saved)) rangeDays = saved;
      }
    } catch (_) { /* ignore */ }
    // trendMode/overlayOn drive the chart's absolute/indexed scale + activity
    // overlay (pure CSS toggles — no reload). geoCountry drives the geography
    // map's country drill-down. All live INSIDE this per-screen UI container (not
    // the page VM), so the dead-control-into-ctx gotcha is avoided (the view
    // reads ctx.releaseDetail directly).
    // D-35: geoPlatform was dropped — the per-platform geo source chips were a
    // dead control (the geo VM has no per-platform breakdown). Re-add geoPlatform
    // here if/when the adapter surfaces geo.countrySources and the view filters
    // countries by source.
    ctx.releaseDetail = {
      rangeDays,
      // Independent range for the Weekly history card (defaults to same as chart's
      // saved range, but settable independently thereafter).
      historyRangeDays: rangeDays,
      hiddenPlatforms: new Set(),
      trendMode: 'absolute',
      overlayOn: false,
      // §3 layout: weekly-history "All N weeks" expander (false = capped at 8 rows).
      historyExpanded: false,
      // S9 U8 §7/§1.6: the Geography section's "SEE ALL N →" in-place
      // expansion (false = capped at the top 8 ranked places).
      geoExpanded: false,
      // optimize-16 U22: the Geography source switch (Apple Music · Spotify).
      // null = the adapter's default source.
      geoSource: null,
    };
  }
  if (!(ctx.releaseDetail.hiddenPlatforms instanceof Set)) {
    ctx.releaseDetail.hiddenPlatforms = new Set();
  }
  // Back-fill historyRangeDays for states created before it existed.
  if (ctx.releaseDetail.historyRangeDays == null) {
    ctx.releaseDetail.historyRangeDays = ctx.releaseDetail.rangeDays;
  }
  // Attribution v1: (re)seed the marker draft from localStorage whenever the
  // route lands on a DIFFERENT release than the draft was last built for — so
  // switching releases never leaks the previous release's typed-but-unsaved
  // marker text into the new page.
  if (ctx.releaseDetail.markerDraftReleaseId !== ctx.currentReleaseId) {
    ctx.releaseDetail.markerDraft = _loadStoredMarker(ctx.currentReleaseId);
    ctx.releaseDetail.markerDraftReleaseId = ctx.currentReleaseId;
  }
  return ctx.releaseDetail;
}

function rerender(ctx) {
  if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  else if (typeof ctx._render === 'function') ctx._render();
}

// Open the Release detail page for a release id. Sets the shared
// currentReleaseId + routes to Music's conditional Release pill, then
// renders. The route loader (below) reads currentReleaseId to fetch the VM.
// Signature is (target, ctx, eventType, event) per the central dispatch;
// ctx === the shared app state.
//
// W-INT-1: routes through the shared drillTo() helper (adapters/drill.js)
// with bypassNavigate:true — this is the ONE consolidated call site whose
// pre-existing shape skips navigateTo/applyRouteAndClearState entirely (Music
// Release is a conditional PILL, not a real route change), so drillTo mirrors
// that exact shape (direct ctx.route/ctx.musicSection/ctx.notice mutation,
// straight to the rerender pump) rather than forcing it through the
// redirect+clear flow the other two consolidated sites use. Label is the
// honest generic "Release" — none of the four real trigger sites
// (catalog-cards.js, catalog/view.js ×3) carry the release's title as a
// data-* attribute today (only human-readable text/aria-label), and adding
// one is out of this unit's scope (consolidating the handler copy-paste, not
// re-shaping four render strings) — never fabricating a title from a DOM
// text-content read keeps this honest per the "never fabricate" rule.
// 1.9 Plan D Releases, Task 8: which control opened the page, so Esc can give
// focus back to it (the grid card or list row in the page, or the rail row).
let _opener = null;

function openRelease(target, ctx) {
  const releaseId = target && target.dataset ? target.dataset.releaseId : null;
  if (!releaseId) return;
  let inRail = false;
  try { inRail = !!(target.closest && target.closest('.mus-rail')); } catch (_) { inRail = false; }
  _opener = { releaseId: String(releaseId), inRail };
  drillTo(ctx, {
    level: 'entity',
    label: 'Release',
    route: 'music',
    section: 'release',
    sectionKey: 'musicSection',
    bypassNavigate: true,
    anchorId: releaseId,
    seed: { currentReleaseId: releaseId },
  });
}

// Manual cover upload. Opens the native image picker via the discography
// upload-artwork channel; on success the cover is stored on the release payload
// (as a data: URL) so re-loading the detail VM renders it inline. Cancel is a
// silent no-op; errors surface as a transient notice.
async function uploadReleaseCover(target, ctx) {
  const releaseId = target && target.dataset ? target.dataset.releaseId : null;
  if (!releaseId || !ctx.activeArtistId) return;
  if (!window.api?.v2?.discography?.uploadArtwork) return;
  let res;
  try {
    res = await window.api.v2.discography.uploadArtwork(ctx.activeArtistId, releaseId);
  } catch (err) {
    showToast('error', `Could not upload cover: ${err.message || err}`);
    if (typeof ctx._render === 'function') ctx._render();
    return;
  }
  if (res && res.ok && res.artworkUrl) {
    // RELEASES WB I-2: a cover change has no undo, so older entries end here.
    changedWithoutUndo();
    showToast('success', 'Cover updated.');
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
    else if (typeof ctx._render === 'function') ctx._render();
  } else if (res && res.error) {
    showToast('error', res.error);
    if (typeof ctx._render === 'function') ctx._render();
  }
  // res.canceled → no-op
}

// 2026-09-27 optimize-16: automatic release cover-art chain (owner approval
// 2026-09-27) — the ••• menu's cover actions. Bridge names from
// electron/preload.js's `covers` namespace (window.api.v2.covers.*). All
// three reload the release (the existing _rerenderWithLoad path) and toast
// the result, mirroring uploadReleaseCover above. reject is available to any
// Mac (a lookup cover is only a guess); findNow/applySuggested are
// writer-only at the render layer (page.js wraps them in writerOnly()), but
// each handler still no-ops defensively if the bridge is missing.
async function _coverAction(target, ctx, bridgeFn, { successMsg, noopReason } = {}) {
  const releaseId = target && target.dataset ? target.dataset.releaseId : null;
  if (!releaseId || !ctx.activeArtistId || typeof bridgeFn !== 'function') return;
  let res;
  try {
    res = await bridgeFn(ctx.activeArtistId, releaseId);
  } catch (err) {
    showToast('error', `Could not update cover: ${err && err.message ? err.message : 'Unknown error'}`);
    return;
  }
  if (res && res.error) {
    showToast('error', res.error);
    return;
  }
  if (res && res.applied === false) {
    showToast('info', (res.reason && noopReason ? noopReason : res.reason) || 'No change made.');
    return;
  }
  changedWithoutUndo(); // RELEASES WB I-2: a cover change has no undo
  showToast('success', successMsg);
  if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  else if (typeof ctx._render === 'function') ctx._render();
}

function releaseCoverReject(target, ctx, eventType) {
  if (eventType && eventType !== 'click') return;
  _coverAction(target, ctx, window.api?.v2?.covers?.reject, { successMsg: 'Cover removed.' });
}

function releaseCoverApplySuggested(target, ctx, eventType) {
  if (eventType && eventType !== 'click') return;
  _coverAction(target, ctx, window.api?.v2?.covers?.applySuggested, { successMsg: 'Cover updated.' });
}

function releaseCoverFindNow(target, ctx, eventType) {
  if (eventType && eventType !== 'click') return;
  _coverAction(target, ctx, window.api?.v2?.covers?.findNow, { successMsg: 'Cover updated.', noopReason: 'No matching cover found.' });
}

// Date-range pills (30d / 90d / 1y / All). value 0 = All. Persisted so the chosen
// window survives a route round-trip (mirrors trends' sa_trends_range).
function setRange(target, ctx, eventType) {
  if (eventType && eventType !== 'click') return;
  const next = Number(target && target.dataset ? target.dataset.range : NaN);
  if (!RANGE_VALUES.has(next)) return;
  const ui = ensureReleaseDetailUiState(ctx);
  if (ui.rangeDays === next) return;
  ui.rangeDays = next;
  try { localStorage.setItem('sa_release_range', String(next)); } catch (_) { /* ignore */ }
  rerender(ctx);
}

// Independent date-range pills for the Weekly history card (historyRangeDays).
// This range ONLY windows the history rows; the chart range is unaffected.
// Uses _rerenderWithLoad so the adapter re-windows the history independently.
function setHistoryRange(target, ctx, eventType) {
  if (eventType && eventType !== 'click') return;
  const next = Number(target && target.dataset ? target.dataset.range : NaN);
  if (!RANGE_VALUES.has(next)) return;
  const ui = ensureReleaseDetailUiState(ctx);
  if (ui.historyRangeDays === next) return;
  ui.historyRangeDays = next;
  rerender(ctx);
}

// Platform show/hide toggle on the chart legend. Mutates the hidden Set (add/
// remove the platformKey). Platform visibility is now a VIEW-LAYER concern: the
// adapter renders ALL series; the view marks hidden series .legend-off / display:none
// via data-hidden on each series element. This means togglePlatform uses
// ctx._render (no adapter reload) — instant response, no re-windowing.
// (Reassign a fresh Set, never mutate in place — REWIRE immutable-state rule.)
function togglePlatform(target, ctx, eventType) {
  if (eventType && eventType !== 'click') return;
  const key = target && target.dataset ? target.dataset.platform : null;
  if (!key) return;
  const ui = ensureReleaseDetailUiState(ctx);
  const next = new Set(ui.hiddenPlatforms);
  if (next.has(key)) next.delete(key); else next.add(key);
  ui.hiddenPlatforms = next;
  // Use _render (view-only flip): the adapter pre-bakes all series; the view
  // filters for the visible axis max and marks hidden lines. No re-load needed.
  if (typeof ctx._render === 'function') ctx._render();
  else rerender(ctx);
}

// Absolute / Indexed trend scale toggle. Pure UI state on ctx.releaseDetail; the
// view swaps the visible SVG group via CSS (no reload needed, but rerender goes
// through the shared path — the adapter ignores trendMode).
function setTrendMode(target, ctx, eventType) {
  if (eventType && eventType !== 'click') return;
  const mode = target && target.dataset ? target.dataset.mode : null;
  if (mode !== 'absolute' && mode !== 'indexed') return;
  const ui = ensureReleaseDetailUiState(ctx);
  if (ui.trendMode === mode) return;
  ui.trendMode = mode;
  rerender(ctx);
}

// Activity-overlay on/off toggle (only rendered when the VM carries overlay
// markers; the handler is a no-op otherwise since the button won't exist).
function toggleOverlay(target, ctx, eventType) {
  if (eventType && eventType !== 'click') return;
  const ui = ensureReleaseDetailUiState(ctx);
  ui.overlayOn = !ui.overlayOn;
  rerender(ctx);
}

// §3 layout: Weekly-history "All N weeks" / "Show fewer" expander. Pure UI state
// (the rows are already in the DOM; the cap is CSS) — a render-only flip, no VM
// reload. Mirrors the trend-mode/overlay toggles but uses _render directly so the
// adapter isn't re-run for a cosmetic cap change.
function toggleHistoryExpand(target, ctx, eventType) {
  if (eventType && eventType !== 'click') return;
  const ui = ensureReleaseDetailUiState(ctx);
  ui.historyExpanded = !ui.historyExpanded;
  if (typeof ctx._render === 'function') ctx._render();
  else rerender(ctx);
}

// S9 U8 §7/§1.6: the Geography section's "SEE ALL N →" / "Show top 8"
// expander. Same render-only flip as the weekly-history expander above — the
// ranked rows are already shaped in the VM (adapters/release-geo-adapter.js),
// so no reload is needed, only a repaint.
function toggleGeoExpand(target, ctx, eventType) {
  if (eventType && eventType !== 'click') return;
  const ui = ensureReleaseDetailUiState(ctx);
  ui.geoExpanded = !ui.geoExpanded;
  if (typeof ctx._render === 'function') ctx._render();
  else rerender(ctx);
}

// optimize-16 U22: the Geography source switch. Every source's panel is
// already derived in the VM (release-geo-adapter.js `bySource`), so switching
// is a repaint — the same render-only flip as the SEE ALL expander. The
// expansion resets so a long list from one source never carries over.
function setGeoSource(target, ctx, eventType) {
  if (eventType && eventType !== 'click') return;
  const value = target && target.dataset ? String(target.dataset.value || '') : '';
  if (!value) return;
  const ui = ensureReleaseDetailUiState(ctx);
  if (ui.geoSource === value) return;
  ui.geoSource = value;
  ui.geoExpanded = false;
  if (typeof ctx._render === 'function') ctx._render();
  else rerender(ctx);
}

// The Geography section's own retry (sectionError's action slot) — a read
// failure there is still A release-detail load failure (the geo panel VM is
// composed inside loadReleaseDetailVM's own Promise.all), so retrying means
// re-running the whole release load, exactly like every other read-failure
// retry on this page.
function retryGeo(target, ctx, eventType) {
  if (eventType && eventType !== 'click') return;
  rerender(ctx);
}

// ── Data-fix: Delete release ──────────────────────────────────────────────────
// Guarded destructive mutation behind confirmModal (tone: danger). A backup is
// taken first on the backend (the data-fixes write model enforces this). On
// success we navigate back to discography (the release is gone); on failure we
// show an honest error toast mapping the backend error codes.
const DELETE_RELEASE_ERROR_MAP = {
  'backup-failed': 'Could not back up the database — nothing was deleted.',
  'not-found':     'Release not found — it may have already been removed.',
  'wrong-account': 'This release does not belong to the current artist.',
  'no-db':         'The database is not ready — please try again in a moment.',
};

async function deleteRelease(target, ctx, eventType) {
  if (eventType && eventType !== 'click') return;
  const releaseId = target && target.dataset ? target.dataset.releaseId : null;
  const releaseTitle = (target && target.dataset ? target.dataset.releaseTitle : null) || 'this release';
  if (!releaseId || !ctx.activeArtistId) return;
  if (!window.api?.v2?.fixes?.deleteReleases) return;

  const confirmed = await confirmModal({
    title: 'Delete release?',
    message: `${releaseTitle === 'this release' ? 'This release' : `“${releaseTitle}”`} and all of its stream history and metric data will be removed. A database backup is taken first, but this can’t be undone from the app.`,
    confirmLabel: 'Delete release',
    cancelLabel: 'Cancel',
    tone: 'danger',
  });
  if (!confirmed) return;

  let result;
  try {
    result = await window.api.v2.fixes.deleteReleases({
      accountId: ctx.activeArtistId,
      releaseIds: [releaseId],
    });
  } catch (err) {
    showToast('error', `Could not delete release: ${err && err.message ? err.message : 'Unknown error'}`);
    return;
  }

  if (result && result.ok) {
    changedWithoutUndo(); // RELEASES WB I-2: a deleted release has no undo
    showToast('success', `"${releaseTitle}" deleted.`);
    // Navigate back to the Catalog pill — the release no longer exists.
    // S5-M4: 'discography' is no longer its own route; stay on 'music'.
    ctx.route = 'music';
    ctx.musicSection = 'catalog';
    ctx.currentReleaseId = null;
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
    else if (typeof ctx._render === 'function') ctx._render();
  } else {
    const code = result && result.code ? result.code : 'unknown';
    const msg = DELETE_RELEASE_ERROR_MAP[code] || `Delete failed (${code}).`;
    showToast('error', msg);
  }
}

// ── Attribution v1 (§1.2/§3.5/§5.3) ─────────────────────────────────────────

// Marker text field — persists the draft to localStorage on every keystroke
// (debounced-free; it's a cheap write) so navigating away and back preserves
// it, but does NOT trigger a scan itself (the scan is an explicit button).
function attributionMarkerInput(target, ctx, eventType) {
  if (eventType !== 'input' && eventType !== 'change') return;
  const releaseId = target && target.dataset ? target.dataset.releaseId : null;
  if (!releaseId) return;
  const value = String(target.value || '').trim();
  const ui = ensureReleaseDetailUiState(ctx);
  ui.markerDraft = value;
  ui.markerDraftReleaseId = releaseId;
  _storeMarker(releaseId, value);
  // No rerender — this is a live-typing field; the DOM already reflects it.
}

// "Scan & link" — runs the exact-match scanner for the CURRENT marker draft.
//
// 1.9 Plan D Releases Task 10: the scan's Undo (D10) is an entry on the one
// shared undo stack with the kit's Undo toast, so ⌘Z reaches it too. It takes
// back only the links this scan NEWLY made: the scan upserts every match, so
// its answer also names posts that were linked before it ran, and undoing
// those would leave the release with fewer links than it had. The links live
// before the scan are read first (the existing linked-posts read); when that
// read fails nothing can say which links are new, so no undo is offered. The
// entry carries the artist the scan ran for.
async function _liveLinkIds(accountId, releaseId) {
  const read = window.api?.v2?.attribution?.linkedPosts;
  if (typeof read !== 'function') return null;
  try {
    const r = await read(accountId, releaseId);
    if (!r || r.error || !Array.isArray(r.links)) return null;
    return new Set(r.links.map((l) => String(l && l.id)));
  } catch (_) {
    return null;
  }
}

function _plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

// The scan / re-scan body. `words` names the toasts for each trigger.
async function _scanAndOffer(ctx, { releaseId, marker, failText, words }) {
  if (!window.api?.v2?.attribution?.scan) return;
  const accountId = ctx.activeArtistId;
  const before = await _liveLinkIds(accountId, releaseId);
  let res;
  try {
    res = await window.api.v2.attribution.scan(accountId, { releaseId, marker });
    if (res && res.error) throw new Error(res.error);
  } catch (err) {
    showToast('error', `${failText}: ${err && err.message ? err.message : 'Unknown error'}`);
    return;
  }
  const matches = (res && Array.isArray(res.matches)) ? res.matches : [];
  const fresh = before ? matches.filter((m) => m && m.id != null && !before.has(String(m.id))) : null;
  const n = fresh ? fresh.length : ((res && res.linked) || 0);
  if (n === 0) {
    showToast('success', words.none);
  } else if (!fresh || !window.api?.v2?.attribution?.undo) {
    showToast('success', words.linked(n));
  } else {
    const ids = fresh.map((m) => m.id);
    pushMusicUndo(ctx, {
      accountId, label: words.linked(n), ownerData: true,
      undo: async (acc) => {
        // R10 m2: a link counts as removed only when this undo took it off
        // (`undone` > 0); one already off answers ok with undone 0 and is
        // neither removed here nor still linked.
        let removed = 0;
        let failed = 0;
        for (const id of ids) {
          try {
            const r = await window.api.v2.attribution.undo(acc, id);
            if (r && r.ok === true) { if (Number(r.undone) > 0) removed += 1; } else failed += 1;
          } catch (_) { failed += 1; }
        }
        if (removed) rerender(ctx);
        if (!failed && removed) {
          showToast('info', `Removed ${_plural(removed, 'link')}.`);
          return true;
        }
        if (!failed) return { ok: false, reason: 'Those links were already removed.' };
        if (!removed) return false;
        // R10 M15: part done is not done; it says what is left.
        return { ok: false, reason: `Only ${removed} of ${_plural(ids.length, 'link')} ${removed === 1 ? 'was' : 'were'} removed. ${failed === 1 ? '1 link is' : `${failed} links are`} still linked.` };
      },
    });
  }
  rerender(ctx);
}

// "Scan & link" — trigger 1 (§3.5): the primary back-scan over already-
// captured posts (D10: auto-link EXACT matches with an undo), on top of the
// per-row Remove in the linked-post list below for later, single undos.
async function attributionScan(target, ctx, eventType) {
  if (eventType && eventType !== 'click') return;
  const releaseId = target && target.dataset ? target.dataset.releaseId : null;
  if (!releaseId || !ctx.activeArtistId) return;
  const ui = ensureReleaseDetailUiState(ctx);
  const marker = String(ui.markerDraft || '').trim();
  if (!marker) {
    showToast('warn', 'Enter a campaign hashtag before scanning.');
    return;
  }
  await _scanAndOffer(ctx, {
    releaseId, marker, failText: 'Could not scan',
    words: {
      linked: (n) => `Linked ${_plural(n, 'post')} to ${marker}.`,
      none: `No matching posts found for "${marker}" yet.`,
    },
  });
}

// "Re-scan" — trigger 2 (§3.5): re-runs the same scan using the currently
// SAVED marker (not necessarily the unsaved draft) to pick up posts captured
// since the last scan. Idempotent by construction (the write-model upsert).
// Same undo as the primary scan.
async function attributionRescan(target, ctx, eventType) {
  if (eventType && eventType !== 'click') return;
  const releaseId = target && target.dataset ? target.dataset.releaseId : null;
  if (!releaseId || !ctx.activeArtistId) return;
  const marker = _loadStoredMarker(releaseId).trim();
  if (!marker) {
    showToast('warn', 'Set a campaign hashtag first, then re-scan.');
    return;
  }
  await _scanAndOffer(ctx, {
    releaseId, marker, failText: 'Could not re-scan',
    words: {
      linked: (n) => `Re-scan linked ${_plural(n, 'post')} for "${marker}".`,
      none: `Re-scan complete. No new matches for "${marker}".`,
    },
  });
}

// Remove (undo) a single linked post from the attribution section's list.
// Non-destructive server-side (undone_at, §2.4) — the row can be re-linked via
// a fresh manual tag or a future re-scan explicitly targeting it.
async function attributionUndoLink(target, ctx, eventType) {
  if (eventType && eventType !== 'click') return;
  const linkId = target && target.dataset ? target.dataset.linkId : null;
  if (!linkId || !ctx.activeArtistId) return;
  if (!window.api?.v2?.attribution?.undo) return;
  try {
    const res = await window.api.v2.attribution.undo(ctx.activeArtistId, linkId);
    if (res && res.error) throw new Error(res.error);
    showToast('info', 'Link removed.');
  } catch (err) {
    showToast('error', `Could not remove link: ${err && err.message ? err.message : 'Unknown error'}`);
    return;
  }
  rerender(ctx);
}

// 2026-09-27 optimize-16 w2c (unit 2.3): 'campaign-start' and
// 'campaign-end-release-detail' are removed with the page's Campaign control
// (replaced by the release window, unit 1.5).

// ── the 1.6 release page (release/page.js) ──────────────────────────────────
// Pin to Today: a per-Mac bookmark to this release (adapters/pins-adapter.js).
function releasePinToday(target, ctx, eventType) {
  if (eventType && eventType !== 'click') return;
  const artist = ctx.activeArtistId;
  const releaseId = target && target.dataset ? target.dataset.releaseId : null;
  if (!artist || !releaseId) return;
  // Task 10: pin and unpin each push one undo entry for this artist.
  const paint = () => { if (typeof ctx._render === 'function') ctx._render(); else rerender(ctx); };
  const had = releasePinned(artist, releaseId);
  if (had) {
    if (!removePin(had.id)) { showToast('error', 'Couldn’t remove the pin. Nothing changed.'); return; }
    pushPinRemovedUndo(ctx, had, paint);
  } else {
    const title = (target.dataset.releaseTitle || '').trim() || 'Release';
    const r = addPin({ accountId: artist, kind: 'release', ref: String(releaseId), label: title, route: 'music', section: 'release' });
    if (!r) { showToast('error', 'Couldn’t pin. Nothing changed.'); return; }
    if (r.created) pushPinAddedUndo(ctx, r.pin, paint);
    else showToast('success', 'Pinned to Today. Pins stay on this Mac.');
  }
  paint();
}

// Per week | Total on the Spotify chart (remembered on this Mac).
function releaseMomentumMode(target, ctx, eventType) {
  if (eventType && eventType !== 'click') return;
  const v = target && target.dataset ? target.dataset.value : null;
  if (v !== 'week' && v !== 'total') return;
  setMomentumMode(v);
  if (typeof ctx._render === 'function') ctx._render();
  else rerender(ctx);
}

// "Where it's played and how listeners found it": rendered only while open.
function releaseMoreToggle(target, ctx, eventType) {
  if (eventType && eventType !== 'click') return;
  const ui = ensureReleaseDetailUiState(ctx);
  ui.moreOpen = !ui.moreOpen;
  if (typeof ctx._render === 'function') ctx._render();
  else rerender(ctx);
}

// The per-service and Tracks tables' headers (1.9 Plan D Releases, Task 8).
// The same key flips the direction; another starts in its own. Session state
// in adapter.js, reset on another release; a render-only flip.
function _tableSort(table) {
  return (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const key = target && target.dataset ? target.dataset.sortKey : null;
    if (!nextReleaseTableSort(ctx.currentReleaseId, table, key)) return;
    if (typeof ctx._render === 'function') ctx._render();
    else rerender(ctx);
  };
}

// ── Esc on the release page (1.9 Plan D Releases, Task 8; design review S11) ──
// app.js's Escape ladder asks this last, after every shell layer. Esc closes
// one layer only: an open ••• menu first; then, with nothing open, it goes
// back to Releases and gives focus to the control that opened the page.
// Under an open sheet (Peek, What else), a modal, a menu or a popover, or
// while typing in a field, the page's own key does nothing.
function _openLayer() {
  // A sheet host, any layer on the one focus stack (a number menu, a source
  // card, a popover, a dialog), or an open aria-modal node in the page.
  return isSheetHostOpen() || topLayer() != null || hasModalLayer();
}

function _typing(doc) {
  const t = doc.activeElement;
  if (!t || !t.tagName) return false;
  return t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable === true;
}

function _focusOpener(doc, releaseId) {
  const list = Array.from(doc.querySelectorAll(`[data-action="open-release"][data-release-id="${String(releaseId).replace(/"/g, '\\"')}"]`));
  if (!list.length) return false;
  const wantRail = !!(_opener && _opener.releaseId === String(releaseId) && _opener.inRail);
  const inRail = (el) => !!(el.closest && el.closest('.mus-rail'));
  const el = list.find((x) => inRail(x) === wantRail) || list[0];
  try { el.focus({ preventScroll: false }); } catch (_) { return false; }
  return true;
}

/** releaseEscape(state) -> true when Esc was taken on the release page. */
export function releaseEscape(state) {
  const doc = typeof document !== 'undefined' ? document : null;
  if (!state || !doc || state.route !== 'music' || state.musicSection !== 'release') return false;
  if (_openLayer() || _typing(doc)) return false;
  const menu = Array.from(doc.querySelectorAll('details.rp-more-menu')).find((d) => d.hasAttribute('open'));
  if (menu) {
    menu.removeAttribute('open');
    const sum = menu.querySelector('summary');
    if (sum && typeof sum.focus === 'function') sum.focus();
    return true;
  }
  const releaseId = state.currentReleaseId;
  state.musicSection = 'catalog';
  state.musicSectionLast = 'catalog';
  const done = typeof state._render === 'function' ? state._render() : null;
  const focus = () => {
    if (releaseId == null) return;
    _focusOpener(doc, releaseId);
    // The render's own focus restore replays over two frames; land after it
    // when it left focus nowhere.
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null;
    if (raf) raf(() => raf(() => { const a = doc.activeElement; if (!a || a === doc.body) _focusOpener(doc, releaseId); }));
  };
  if (done && typeof done.then === 'function') done.then(focus, () => {});
  else focus();
  return true;
}

export const actions = {
  'open-release': openRelease,
  'release-services-sort': _tableSort('services'),
  'release-tracks-sort': _tableSort('tracks'),
  'upload-release-cover': uploadReleaseCover,
  'release-cover-reject': releaseCoverReject,
  'release-cover-apply-suggested': releaseCoverApplySuggested,
  'release-cover-find-now': releaseCoverFindNow,
  'release-delete': deleteRelease,
  'release-detail-set-range': setRange,
  'release-history-set-range': setHistoryRange,
  'release-detail-toggle-platform': togglePlatform,
  'trend-mode': setTrendMode,
  'toggle-overlay': toggleOverlay,
  'release-history-expand': toggleHistoryExpand,
  'release-geo-expand': toggleGeoExpand,
  'release-geo-retry': retryGeo,
  'release-geo-source': setGeoSource,
  'attribution-marker-input': attributionMarkerInput,
  'attribution-scan': attributionScan,
  'attribution-rescan': attributionRescan,
  'attribution-undo-link': attributionUndoLink,
  'release-pin-today': releasePinToday,
  'release-momentum-mode': releaseMomentumMode,
  'release-more-toggle': releaseMoreToggle,
  // geo-country / geo-zoom-reset / geo-search / geo-countries-toggle /
  // geo-zoom-in / geo-zoom-out / demo-platform-tab / seg-platform-tab are now
  // registered on the discography screen (audience sections moved there).
};

// Route loader. Composes the Release detail page VM from the discography read
// model, keyed by the shared state.currentReleaseId (set by 'open-release').
// ARTIST-LEVEL: account-scoped via state.activeArtistId, NO personaId. Nulls the
// VM (→ honest empty state) when there's no active artist or release id.
export async function load(state) {
  if (!state.activeArtistId || state.currentReleaseId == null) {
    state.releaseDetailPage = null;
    return;
  }
  // Thread the per-screen chart UI state (range + hidden platforms) into the
  // adapter so it windows/thins/filters the chart for the active selection. Still
  // ARTIST-LEVEL (no personaId) — the adapter never passes one downstream.
  const ui = ensureReleaseDetailUiState(state);
  // DEEP-015: capture the artist+release this load is FOR; either changing
  // before the await resolves means the result is stale and must be dropped.
  const loadArtist = state.activeArtistId;
  const loadReleaseId = state.currentReleaseId;
  const vm = await loadReleaseDetailVM(state.activeArtistId, state.currentReleaseId, {
    rangeDays: ui.rangeDays,
    historyRangeDays: ui.historyRangeDays,
    hiddenPlatforms: ui.hiddenPlatforms,
  });
  if (state.activeArtistId !== loadArtist || state.currentReleaseId !== loadReleaseId) return;
  state.releaseDetailPage = vm;
}
