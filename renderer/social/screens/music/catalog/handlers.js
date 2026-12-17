// screens/discography/handlers.js — Discography delegated actions + route loader.
//
// Per-screen handler module for the 3.5 rewire (mirrors screens/dashboard/ and
// screens/trends/ handlers.js). Handlers mutate the ONE shared `state` object
// (passed as `ctx` by the central dispatch) and re-render via the shared
// `ctx._rerenderWithLoad` hook the boot installs — never a second render loop
// (REWIRE-ARCHITECTURE rules 1 & 2).
//
// This screen owns ONLY the sort dropdown. The other affordances are GLOBAL
// actions already registered in app.js and reused as-is:
//   - 'open-release'  → sets state.currentReleaseId + routes to release-detail
//                       (drives both the table rows AND the clickable "Top
//                        release" / "Fastest this week" summary cards, Q23).
//   - 'open-import'   → opens the CSV import modal.
// The mockup's no-op date-range dropdown is DROPPED (Q22). No needs-wiring stub
// is needed: every control on this screen drives real behavior.
//
// Discography is ARTIST-LEVEL — the loader NEVER threads a personaId
// (REWIRE-ARCHITECTURE rule 6).
import { loadDiscographyVM, SORT_KEYS, LIST_SORT_KEYS, parseSort, formatSort, defaultSortDir, STREAMS_SORT_KEYS, nextStreamsSort } from './adapter.js';
import { confirmModal, showToast } from '../../../core/toast.js';
import { isCatalogRailOpen, setCatalogRailOpen, catalogPinned, CATALOG_PIN_REF, setCatalogReleasesViewMode, catalogFilterActions, catalogVersionActions } from './view.js';
import { addPin, removePin } from '../../../adapters/pins-adapter.js';
// 1.9 Plan D Releases Task 10: the screen's undo goes on the one shared stack.
import { pushMusicUndo, pushPinAddedUndo, pushPinRemovedUndo, changedWithoutUndo } from '../undo-entry.js';

// S7-A3: ensureDiscographyAudienceUiState (the account-scoped Discovery/
// Demographics/Geo UI-selector state) is RETIRED along with the sections it
// drove — see view.js's retirement note. ctx.discographyAudience itself is
// removed from music/index.js's stateInit/ctxKeys.

// Fresh select-mode state for the manual album/EP grouping flow.
function freshSelect(active) {
  return { active: !!active, picked: {}, type: 'album', name: '', error: null, busy: false };
}

function ensureSelect(ctx) {
  if (!ctx.discographySelect) ctx.discographySelect = freshSelect(false);
  return ctx.discographySelect;
}

function rerender(ctx) {
  if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
}

// Action handlers registered into core/events.js. Signature:
//   (target, ctx, eventType, event) => …  (ctx === the shared app state)
export const actions = {
  // numbers-17 U3: the 'Show one service' filter (view.js catalogFilterActions).
  ...catalogFilterActions,
  // 1.9 Plan D Releases Task 6: a version disclosure (view.js catalogVersionActions).
  ...catalogVersionActions,

  // Sort the Releases table. Native <select> → only act on 'change'. Stores the
  // sort key on the shared state and re-renders; the view re-sorts the same VM
  // in place (the adapter returns the unsorted release set). Reuses the shared
  // reload-render hook to keep the single render path + scroll preservation
  // intact — the artist-level reload is cheap and idempotent.
  'discography-set-sort': (target, ctx, eventType) => {
    // The dropdowns change; the rail's sort switch clicks (design-17 U2); a
    // List table header clicks with its data-sort-key (1.9 Plan D Task 7): the
    // same key again flips the direction, another key starts in its own.
    let next;
    const headerKey = target && target.dataset ? target.dataset.sortKey : null;
    if (eventType === 'change') next = target.value || 'streams';
    else if (eventType === 'click' && headerKey) {
      if (!LIST_SORT_KEYS.includes(headerKey)) return;
      const cur = parseSort(ctx.discographySort);
      const dir = cur.key === headerKey ? (cur.dir === 'desc' ? 'asc' : 'desc') : defaultSortDir(headerKey);
      next = formatSort(headerKey, dir);
      if (ctx.discographySort === next) return;
      ctx.discographySort = next;
      rerender(ctx);
      return;
    } else if (eventType === 'click' && target.dataset && target.dataset.value) next = target.dataset.value;
    else return;
    if (!SORT_KEYS.has(next)) return;
    if (ctx.discographySort === next) return;
    ctx.discographySort = next;
    rerender(ctx);
  },

  // 1.9 Plan D Task 7b: the Streams gained table's headers (Gained, Total so
  // far). The same key flips the direction; another starts largest first.
  // Session state in adapter.js; a render-only flip.
  'catalog-streams-sort': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const key = target && target.dataset ? target.dataset.sortKey : null;
    if (!STREAMS_SORT_KEYS.includes(key)) return;
    nextStreamsSort(key);
    if (typeof ctx._render === 'function') ctx._render();
    else rerender(ctx);
  },

  // 2026-09-27 optimize-16: the Releases catalog's Grid | List view choice
  // (view.js's catalogReleasesViewMode/setCatalogReleasesViewMode) — a pure
  // render-only flip, remembered on this Mac via localStorage (try/catch
  // inside the setter), never a reload.
  'catalog-releases-view-set': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const mode = target && target.dataset ? target.dataset.value : null;
    if (mode !== 'grid' && mode !== 'list') return;
    setCatalogReleasesViewMode(mode);
    if (typeof ctx._render === 'function') ctx._render();
    else rerender(ctx);
  },

  // ── Manual album/EP grouping ───────────────────────────────────────────────

  // THE TRACE / cadence inspect door (FW pixel-gate defect A). DIGEST §2.12
  // puts the Capture Cadence Rail "on-demand on cards" — this is the demand.
  // A pure UI toggle over a boolean the view reads; no VM field changes, so it
  // rides the same shared re-render every other toggle on this screen uses.
  'catalog-cadence-inspect': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    ctx.catalogCadenceOpen = !ctx.catalogCadenceOpen;
    rerender(ctx);
  },

  // 2026-09-25 optimize-16 w2a1 (u24): "Show release list" / "Hide release list" on
  // the Catalog report (DESIGN-1.6 §5.4: the rail is collapsed by default on
  // the report and can be brought back). A view-only flag keyed by artist, so
  // an artist switch collapses it again; a plain re-render, no reload.
  // Pin to Today (unit 1.5 pins; w2a1i 2026-09-25): pins the Catalog report
  // itself (a screen pin, a reference — never a figure). Pins stay on this Mac.
  'catalog-pin-today': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const artist = ctx.activeArtistId;
    if (!artist) return;
    // Task 10: pin and unpin each push one undo entry for this artist.
    const paint = () => { if (typeof ctx._render === 'function') ctx._render(); else rerender(ctx); };
    const had = catalogPinned(artist);
    if (had) {
      if (!removePin(had.id)) { showToast('error', 'Couldn’t remove the pin. Nothing changed.'); return; }
      pushPinRemovedUndo(ctx, had, paint);
    } else {
      const r = addPin({ accountId: artist, kind: 'screen', ref: CATALOG_PIN_REF, label: 'Music › Catalog', route: 'music', section: 'catalog' });
      if (!r) { showToast('error', 'Couldn’t pin. Nothing changed.'); return; }
      if (r.created) pushPinAddedUndo(ctx, r.pin, paint);
      else showToast('success', 'Pinned to Today. Pins stay on this Mac.');
    }
    paint();
  },

  'catalog-rail-toggle': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    setCatalogRailOpen(ctx.activeArtistId, !isCatalogRailOpen(ctx.activeArtistId));
    if (typeof ctx._render === 'function') ctx._render();
    else rerender(ctx);
  },

  // Expand/collapse an album/EP group row inline to its member rows.
  'discography-toggle-group': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const id = target.dataset.groupId;
    if (!id) return;
    if (!ctx.discographyExpandedGroups) ctx.discographyExpandedGroups = {};
    ctx.discographyExpandedGroups[id] = !ctx.discographyExpandedGroups[id];
    rerender(ctx);
  },

  // Enter/exit select mode (the "Group" header toggle and the bar's Cancel).
  // Exiting always clears picks/title so a reopened bar starts fresh.
  'discography-select-toggle': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const s = ensureSelect(ctx);
    ctx.discographySelect = freshSelect(!s.active);
    rerender(ctx);
  },

  // Toggle a song row in/out of the pending group.
  'discography-toggle-pick': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const s = ensureSelect(ctx);
    if (!s.active) return;
    const id = target.dataset.releaseId;
    if (!id) return;
    const picked = { ...(s.picked || {}) };
    if (picked[id]) delete picked[id];
    else picked[id] = true;
    ctx.discographySelect = { ...s, picked, error: null };
    rerender(ctx);
  },

  // Album vs EP for the pending group.
  'discography-group-type': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const s = ensureSelect(ctx);
    if (!s.active) return;
    const type = target.dataset.type === 'ep' ? 'ep' : 'album';
    if (s.type === type) return;
    ctx.discographySelect = { ...s, type };
    rerender(ctx);
  },

  // Capture title keystrokes into state WITHOUT a full re-render (the trends
  // milestone-draft pattern — a per-keystroke render rebuilds the input and
  // drops the caret). The view reinjects value= on the next render.
  //
  // BUG FIX: we DO update the Create button's disabled state + hint tooltip
  // directly in the DOM after mutating s.name so the button becomes clickable
  // as soon as the conditions are met (≥2 picks AND a non-blank name).
  // A disabled <button> never fires click events — without this targeted update
  // the user could never click Create even after typing a valid name.
  'discography-group-name': (target, ctx, eventType) => {
    if (eventType && eventType !== 'input') return;
    const s = ensureSelect(ctx);
    if (!s.active) return;
    s.name = target.value;
    // Targeted DOM update — enable/disable the Create button without re-rendering
    // (which would rebuild the <input> and lose caret position).
    try {
      const bar = target.closest('.disc-group-bar');
      if (!bar) return;
      const btn = bar.querySelector('[data-action="discography-group-create"]');
      if (!btn) return;
      // Mirror the canCreate logic from renderGroupBar.
      const picked = s.picked || {};
      const releases = ctx.discography && Array.isArray(ctx.discography.releases) ? ctx.discography.releases : [];
      const count = releases.filter((r) => !r.isGroup && picked[r.id]).length;
      const nameTrimmed = s.name.trim();
      const canCreate = count >= 2 && nameTrimmed.length > 0 && !s.busy;
      btn.disabled = !canCreate;
      if (!canCreate) {
        const hint = count < 2 ? 'Pick at least 2 songs' : `Name the ${s.type === 'ep' ? 'EP' : 'album'}`;
        btn.title = hint;
      } else {
        btn.removeAttribute('title');
      }
    } catch (_) { /* DOM unavailable (tests) */ }
  },

  // Create the group from the current picks. Validates locally (≥2 songs +
  // a title), then calls v2:releaseGroup:create; on success leaves select mode
  // and reloads so the new rollup row appears.
  'discography-group-create': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const s = ensureSelect(ctx);
    if (!s.active || s.busy) return;
    const memberReleaseIds = Object.keys(s.picked || {}).filter((id) => s.picked[id]);
    const title = (s.name || '').trim();
    if (memberReleaseIds.length < 2) {
      ctx.discographySelect = { ...s, error: 'Pick at least 2 songs to group.' };
      rerender(ctx);
      return;
    }
    if (!title) {
      ctx.discographySelect = { ...s, error: `Name the ${s.type === 'ep' ? 'EP' : 'album'} first.` };
      rerender(ctx);
      return;
    }
    if (!ctx.activeArtistId) {
      ctx.discographySelect = { ...s, error: 'No artist selected. Select an artist and try again.' };
      rerender(ctx);
      return;
    }
    if (!window.api?.v2?.releaseGroups?.create) {
      ctx.discographySelect = { ...s, error: 'Group creation is not available (API missing).' };
      rerender(ctx);
      return;
    }
    ctx.discographySelect = { ...s, name: title, busy: true, error: null };
    rerender(ctx);
    // Task 10: the artist and the stored groups are taken before the write,
    // so the undo knows whom it is for and whether the write replaced a group.
    // WB follow-up: read from the store, never from the list on screen (a
    // group made a moment ago may not be on it yet). A failed read means no
    // undo; the create itself still runs.
    const accountId = ctx.activeArtistId;
    const before = await _readStoredReleases(accountId);
    let result;
    try {
      result = await window.api.v2.releaseGroups.create(accountId, {
        title,
        releaseType: s.type === 'ep' ? 'ep' : 'album',
        memberReleaseIds,
      });
    } catch (err) {
      result = { error: err && err.message ? err.message : String(err) };
    }
    if (!result || result.error) {
      ctx.discographySelect = {
        ...ctx.discographySelect,
        busy: false,
        error: (result && result.error) || 'Could not create the group.',
      };
      rerender(ctx);
      return;
    }
    // Success: exit select mode and auto-expand the new group so the user sees
    // the members landed where they expect.
    ctx.discographySelect = freshSelect(false);
    if (!ctx.discographyExpandedGroups) ctx.discographyExpandedGroups = {};
    const groupId = result.group && result.group.id ? String(result.group.id) : null;
    if (groupId) ctx.discographyExpandedGroups[groupId] = true;
    // Undo dissolves the new group. Pushed only when the group is new: a title
    // that matched a group already there updated that group in place (the
    // `group:<title>` key), and dissolving it would delete the group that was
    // there before. With the stored groups unknown, no undo either.
    const titleKey = _titleKey(title);
    const replaced = !before || before.some((r) => r && r.isGroup
      && (String(r.id) === groupId || _titleKey(r.title) === titleKey));
    const done = `Grouped ${memberReleaseIds.length} releases as “${title}”.`;
    if (groupId && !replaced) {
      pushMusicUndo(ctx, {
        accountId, label: done, ownerData: true,
        undo: async (acc) => {
          const api = window.api && window.api.v2 && window.api.v2.releaseGroups;
          if (!api || typeof api.dissolve !== 'function') return false;
          // R10 I1: the group is read again first. Dissolving takes the whole
          // group row with it, so it runs only on the group exactly as it was
          // made: same title, same members, no cover of its own.
          // RELEASES WB I-1: read from the store, never from the list on
          // screen (its reload may not have landed: a group just made, or a
          // cover just uploaded, is not on it yet). A read that fails decides
          // nothing: refused, nothing changed.
          const stored = await _readStoredReleases(acc);
          if (!stored) return { ok: false, reason: 'Not undone: the catalog couldn’t be read. Nothing changed.' };
          const now = stored.find((r) => r && r.isGroup && String(r.id) === groupId) || null;
          if (!now) return { ok: false, reason: 'Not undone: that group is no longer there.' };
          if (!_sameGroup(now, title, memberReleaseIds)) return { ok: false, reason: 'Not undone: that group has changed since.' };
          if (_hasOwnCover(now)) return { ok: false, reason: 'Not undone: that group has a cover of its own now.' };
          let r;
          try { r = await api.dissolve(acc, groupId); } catch (_) { return false; }
          if (!r || r.error || r.ok !== true) return false;
          if (r.removed === false) return { ok: false, reason: 'Not undone: that group is no longer there.' };
          if (ctx.discographyExpandedGroups) delete ctx.discographyExpandedGroups[groupId];
          showToast('info', `Ungrouped “${title}”.`);
          rerender(ctx);
          return true;
        },
      });
    } else {
      showToast('success', done);
    }
    rerender(ctx);
  },

  // Dissolve a group (members return to the top-level list — never deleted).
  // R10 C1: every ungroup asks first and pushes no undo. Dissolve deletes the
  // group row, and a re-create makes a different group (a new id: the group's
  // release date, stored fields, post links, pitch rows and Today pins stay
  // behind), so no undo could restore what was there. The confirm names the
  // cover only for a group with a cover of its own.
  'discography-ungroup': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const id = target.dataset.groupId;
    if (!id || !ctx.activeArtistId) return;
    if (!window.api?.v2?.releaseGroups?.dissolve) return;
    const accountId = ctx.activeArtistId;
    const title = target.dataset.groupTitle || 'this group';
    const group = (_releasesShown(ctx) || []).find((r) => r && r.isGroup && String(r.id) === String(id)) || null;
    const okGo = await confirmModal({
      message: _hasOwnCover(group)
        ? `Ungroup “${title}”? The songs stay in your catalog. The group's own cover is not kept.`
        : `Ungroup “${title}”? The songs stay in your catalog. Only the album or EP is removed.`,
      confirmLabel: 'Ungroup',
    });
    if (!okGo) return;
    let result;
    try {
      result = await window.api.v2.releaseGroups.dissolve(accountId, id);
    } catch (err) {
      result = { error: err && err.message ? err.message : String(err) };
    }
    // RELEASES WB I-2: an ungroup pushes no entry, so older entries end here
    // (⌘Z after it never reaches past it to dissolve an earlier group). Also
    // after a failed call: what it changed is not known.
    changedWithoutUndo();
    if (!result || result.error) {
      showToast('error', `Couldn’t ungroup “${title}”.`);
    } else {
      if (ctx.discographyExpandedGroups) delete ctx.discographyExpandedGroups[id];
      showToast('success', `Ungrouped “${title}”.`);
    }
    rerender(ctx);
  },

  // S7-A3: the Geo/demographics UI actions ('geo-country', 'geo-zoom-reset',
  // 'geo-search', 'geo-countries-toggle', 'geo-zoom-in', 'geo-zoom-out',
  // 'demo-platform-tab', 'seg-platform-tab', 'geo-platform-tab',
  // 'geo-song-select') are RETIRED along with the Discovery/Demographics/Geo
  // sections they controlled — see view.js's retirement note. The UI-selector
  // state they mutated (ctx.discographyAudience — demoPlatform/segPlatform/
  // geoPlatform/geoSong/geoCountry/geoSearch/geoCountriesExpanded) has no
  // remaining reader and is removed from music/index.js's stateInit/ctxKeys.
};

// ── Task 10 helpers: what the screen shows of a group ───────────────────────

// RELEASES WB I-1: the releases as stored now, read with the screen's own
// catalog read (no new channel), or null when the read fails.
async function _readStoredReleases(accountId) {
  try {
    const vm = await loadDiscographyVM(accountId);
    return vm && Array.isArray(vm.releases) ? vm.releases : null;
  } catch (_) {
    return null;
  }
}

// A group title as main matches it: NFC, trimmed; case folded so a match in
// another case also counts as "already there" (refusing an undo is the safe side).
function _titleKey(t) {
  return typeof t === 'string' ? t.normalize('NFC').trim().toLowerCase() : '';
}

// The releases on screen (this artist's catalog VM), or null when unknown.
function _releasesShown(ctx) {
  const d = ctx && ctx.discography;
  return d && Array.isArray(d.releases) ? d.releases : null;
}

// R10 I1: true when a group on screen still has exactly the title and the
// members it was made with (members compared as a set: the read model orders
// them by track).
function _sameGroup(group, title, memberIds) {
  if (!group || group.isGroup !== true) return false;
  // RELEASES WB: main stores the title NFC; a title typed decomposed is the same title.
  const now = typeof group.title === 'string' ? group.title.normalize('NFC').trim() : '';
  if (now !== String(title).normalize('NFC').trim()) return false;
  const ids = Array.isArray(group.members) ? group.members.map((m) => (m && m.id != null ? String(m.id) : '')) : [];
  const want = new Set(memberIds.map(String));
  return ids.length === want.size && new Set(ids).size === want.size && ids.every((x) => want.has(x));
}

// A cover of the group's own: a cover the group does not borrow from one of
// its members (the read model lends an artless group a member's cover).
function _hasOwnCover(group) {
  if (!group || !group.artworkUrl) return false;
  const members = Array.isArray(group.members) ? group.members : [];
  return !members.some((m) => m && m.artworkUrl && m.artworkUrl === group.artworkUrl);
}

// Route loader. Composes the Discography page VM from the existing read path.
// ARTIST-LEVEL: never pass a personaId (REWIRE-ARCHITECTURE rule 6).
export async function load(state) {
  if (!state.activeArtistId) {
    state.discography = null;
    return;
  }
  // DEEP-015: a slow load for the PRIOR artist must not clobber the newly-
  // switched-to artist's discography.
  const loadArtist = state.activeArtistId;
  const vm = await loadDiscographyVM(state.activeArtistId);
  if (state.activeArtistId !== loadArtist) return;
  state.discography = vm;
}
