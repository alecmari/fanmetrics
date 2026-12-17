// screens/settings/handlers.js — Settings screen: merged actions + route loader.
//
// Settings is ONE route ('settings') with FIVE sub-sections dispatched by
// state.settingsSection ∈ {personas, connections, appearance, workspace,
// organization} (OVERNIGHT-SHELL-REDESIGN unit 8 REDO, KICKOFF.md §5 item 8:
// the ratified V5 trio is Appearance + Connections + Organization; Personas &
// Accounts / Workspace stay as unruled OPEN-QUESTION segments — see
// screens/settings/index.js's SECTIONS map). Each section file owns its own
// render fn + actions; this module merges those actions, adds the
// section-switch action (now dispatched from the topbar SUBBAR, not a local
// nav rail — see `routeActions` below), and provides the route loader that
// mirrors the legacy app.js settings load branch.
//
// TASK 8-SHELL-REDO: Scraping and Export & Sync are RETIRED as Settings
// mini-routes — KICKOFF §5 item 8 names only Appearance/Connections/
// Organization. Their real, non-duplicated controls are merged into the Data
// screen (Data → Collect / Data → Export — see the 'bodies' file-ownership
// bucket for that merge, out of this file's shell-only scope). A
// settings-set-section/subbar-select visit for section='scraping' or
// 'export-sync' redirects into the Data screen, mirroring the existing
// 'health'→data+health precedent below verbatim.
//
// OE-U1: 'integrations' retired as its own sub-nav entry/section — merged
// into 'connections'. The App Services rows (Meta advanced token, YouTube,
// Apify, Twitch, AI insights, Google Sheets) that used to render at
// screens/settings/integrations.js now render inside
// screens/connections/view.js's renderConnectionsView() using the SAME
// .conn-row token-card language as the platform rows above them. Their
// actions were relocated verbatim into `settingsActions` below (they read/
// write top-level ctx fields — ctx.settings, ctx.sheets, ctx.settingsBusy,
// ctx.integrationsExpanded — the same regardless of which section renders
// them).
//
// Handlers mutate the ONE shared `state` object (passed as `ctx` by the central
// dispatch) and re-render via the shared scroll-preserving hook the boot
// installs on state — never a second render loop (REWIRE rules 1 & 2). The
// central dispatcher consults the registry FIRST, so these registered handlers
// OVERRIDE the legacy app.js settings-* / persona-* / appearance-* / sheets-*
// switch branches. Seam E5 folded app.js's remaining inline settings-patch
// handlers (patchSetting + every settings-*/sheets-* IPC round-trip branch)
// directly into `settingsActions` below — app.js's handleAction switch now
// carries no settings-specific branches at all; the registry above wins for
// every one of them.
import { loadSettingsBundle } from '../../adapters/accounts-adapter.js';
import { loadPersonasVM } from '../../adapters/personas-adapter.js';
import { loadWorkspaceVM } from '../../adapters/workspace-adapter.js';
import { loadOrganizationVM } from '../../adapters/organization-adapter.js';
import { loadSettingsChassisVM } from '../../adapters/settings-adapter.js';
import { loadRouteData, navigateTo } from '../../router/index.js';
// U-70 (overnight renderer port): the ported chassis's section vocabulary.
// `isSettingsSection` is the SAME predicate the rail and the registry use —
// one table (screens/settings/rail.js), so a rail button, a registry key and
// this handler's guard can never disagree about which ten sections exist.
import { resolveSettingsSection } from './rail.js';
// U-70 · the section registry's DATA door. Imported for `loadSettingsSection`
// only; the chassis render itself is called from index.js, not from here.
import { loadSettingsSection } from './view.js';

import { personasActions } from './personas.js';
import { appearanceActions } from './appearance.js';
import { livelinessActions } from './liveliness.js';
import { workspaceActions } from './workspace.js';
import { organizationActions } from './organization.js';
import { accountActions, reloadIdentity } from './account.js';
import { actions as connectionsActions, load as loadConnections } from '../connections/handlers.js';

import { showToast, confirmModal } from '../../core/toast.js';
import { exportWorkspaceWithBoard, restoreBoardSnapshot, boardSnapshot } from '../../adapters/pins-adapter.js';
import { fmtCount } from '../../lib/passport-format.js';
// 2026-09-24 optimize-16 (item 65): the rail header's ⓘ (and every other
// `data-action="pop"` on this screen) needs the popover engine booted from
// this screen's own mount — the same idempotent call Connections, Music,
// Today, Content and Explore make from theirs.
import { initPopover } from '../../components/popover.js';
// S1-U4: 'health' removed — it's no longer a settings sub-section (see
// screens/data/sections/health.js). A settings deep-link that still asks for
// section='health' (e.g. a stale bookmark/link built before this swap) is
// intercepted by `_setSettingsSection` below and redirected to the Data
// screen's own Health pill instead of silently no-op'ing.
// S8-B2 added 'organization' (S8-ADMIN-DECISIONS.md D2).
// OE-U1: 'integrations' removed — merged into 'connections' (the owner's
// finding: the two sections looked mismatched; now one section, one
// token-card standard). A stale section='integrations' deep-link is
// intercepted below and redirected to 'connections'.
// TASK 8-SHELL-REDO: 'scraping'/'export-sync' removed — see file header.
// U1 (R8): 'account' is the in-app CLOUD identity section (screens/settings/
// account.js). state/index.js's own SETTINGS_SECTIONS Set is the restore-time
// mirror of this one and gains the same id in the same commit — a test pins
// that the two Sets are identical, precisely so a section can never be
// switchable at runtime yet unrestorable on the next boot.
const SETTINGS_SECTIONS = new Set(['personas', 'connections', 'appearance', 'workspace', 'organization', 'account']);
const SETTINGS_SECTION_KEY = 'sa_settings_section';

// Stage 1.1 — the updates-disabled state, as the UI has to speak it.
//
// The main process refuses check and install with this exact stable code
// (electron/updater-logic.js's UPDATES_DISABLED_CODE); the renderer matches on
// the code, never on the prose, so re-wording the message cannot silently turn
// the honest branch back into the generic one. The fallback below exists only
// for a payload that carried the code without a message.
//
// This is a STATE, not a transient error, so it is an 'info' toast and never
// says "try again later" — trying again later changes nothing while the switch
// is on. The persistent surface is the Software updates card, which reads the
// snapshot's own `state: 'disabled'` field via ctx.updaterStatus (refreshed
// below on every check). All text goes through showToast, which writes with
// textContent — no HTML is constructed from a main-process string.
const UPDATES_DISABLED_CODE = 'UPDATES_DISABLED';
const UPDATES_DISABLED_FALLBACK = 'Updates are turned off for this installation.';

function updatesDisabledText(result) {
  const fromMain = result && (result.message || result.error);
  return typeof fromMain === 'string' && fromMain.trim()
    ? fromMain.trim()
    : UPDATES_DISABLED_FALLBACK;
}

// Stage 1.1 round 2 — the FAILED check, which had no branch at all.
//
// `checkNow` resolves to four typed shapes: disabled, no-feed, checked-ok, and
// FAILED (`{ ok:false, skipped:false, checked:true, code:'UPDATE_CHECK_FAILED',
// state:'error' }`). The first three had branches; the fourth fell through to
// the final `else` and rendered the green "Update check complete." — the app
// reporting a success for a check that ran and failed, which is the same class
// of dishonesty this whole unit exists to remove, pointing the other way.
//
// A failure is an 'error' toast and it carries main's own reason, because
// "could not check" plus the actual cause is what makes the next step obvious.
// showToast writes with textContent, so a message from the main process cannot
// carry markup into the DOM.
const UPDATE_CHECK_FAILED_FALLBACK = 'Could not check for updates right now.';

function updateCheckFailedText(result) {
  const fromMain = result && (result.message || result.error);
  return typeof fromMain === 'string' && fromMain.trim()
    ? `Update check failed: ${fromMain.trim()}`
    : UPDATE_CHECK_FAILED_FALLBACK;
}

function rerender(ctx) {
  if (typeof ctx._rerenderWithLoad === 'function') return ctx._rerenderWithLoad();
  if (typeof ctx._render === 'function') return ctx._render();
  return undefined;
}

// 2026-09-24 optimize-16 Scroll K: the section pane no longer scrolls on its
// own — it flows into `main.content`, the one scroll plane. A rail move is a
// same-route render, so the shell's scroll keeper would hold the plane where
// the previous section left it; arriving at a section starts at its top (the
// artifact's `keep = navigated ? 0 : …`). Deferred two frames so it lands
// after app.js's own post-render restore, as explore/handlers.js does.
function _planeToTop() {
  if (typeof document === 'undefined') return;
  const apply = () => {
    const el = document.querySelector('.content');
    if (el) el.scrollTop = 0;
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(apply));
  else apply();
}

// Seam E5: shared settings-patch helper, folded in from app.js's patchSetting.
// Writes one key through window.api.settings.patch, re-fetches the settings
// bundle so the UI reflects the persisted value, surfaces a save
// success/error notice, then re-renders. ctx (not module state) carries the
// mutation so this stays testable with a fake state object like every other
// handler in this file.
async function patchSetting(ctx, patch) {
  try {
    const result = await window.api.settings.patch(patch);
    if (result && result.success === false) throw new Error(result.error || 'Could not update setting');
    ctx.settings = await loadSettingsBundle();
    showToast('success', 'Setting saved.');
  } catch (error) {
    showToast('error', 'Couldn’t save that setting. Try again; if it keeps failing, quit and reopen the app.');
  }
  rerender(ctx);
}

// Shared section-switch logic — used by BOTH the retained 'settings-set-
// section' click action (below; still dispatched by any existing caller
// that reads target.dataset.section) and the TASK 8-SHELL-REDO
// subbar-hosted 'subbar-select' route action (`routeActions`, further
// down): the section rail itself moved out of the page body into the
// topbar subbar this pass, but the section-switch behavior — every
// redirect + hygiene reset + lazy load — is unchanged. Mirrors screens/
// data/handlers.js's `_setDataSection` / screens/music/handlers.js's
// `_setMusicSection` precedent exactly (same two-caller shared-helper
// shape, same reason: two entry points must never drift).
//
// Persists the section + clears the transient persona/workspace/org create-
// edit UI so switching sections never leaves a stale inline form open.
// Reloads so the new section's loader (e.g. personas VM / sheets config)
// runs.
async function _setSettingsSection(ctx, rawSection) {
  let section = rawSection;
  // S1-U4: 'health' is no longer a settings section — redirect a stale
  // deep-link straight to the Data screen's Health pill (REHOMED_SECTIONS-
  // equivalent handling for the one shape router/index.js's REHOMED_ROUTES
  // doesn't itself see: a route='settings' visit that ALREADY carries
  // data-section="health", not a bare route='health' visit). navigateTo
  // runs the exact same redirect+clear+load+render flow every other
  // navigation uses — no second render path.
  // U1.1 (audit F-00 / D16) SUPERSEDES the S1-U4 and TASK 8-SHELL-REDO
  // dispositions described immediately above: all three stale settings
  // sections — 'health', 'scraping', 'export-sync' — used to redirect onto the
  // Data screen's matching pill. Data is retired, so those three redirects now
  // point at Connections instead, which is where capture and device settings
  // live. The `afterClear` section seeds go with them: Connections is a
  // top-level route with no sub-section to seed, and seeding `ctx.dataSection`
  // for a screen nobody can reach would be the kind of quiet leftover that
  // makes a future reader think Data is still live.
  //
  // Collapsed into ONE branch rather than three identical ones: the three ids
  // now share a destination, so three copies could only drift.
  if (section === 'health' || section === 'scraping' || section === 'export-sync') {
    await navigateTo(ctx, 'connections', {
      rerenderWithLoad: () => rerender(ctx),
    });
    return;
  }
  // OE-U1: 'integrations' retired as its own sub-nav entry — merged into
  // 'connections' (P4-2's token-card standard now covers every card in that
  // section, not just Meta/TikTok). A stale deep-link/coach-mark/palette
  // entry that still asks for section='integrations' seeds 'connections'
  // instead of silently no-op'ing, same posture as the health redirect above
  // (same-route section seed here, since integrations never had its own
  // top-level route to navigateTo away from).
  if (section === 'integrations') section = 'connections';
  if (!section || !SETTINGS_SECTIONS.has(section)) return;
  ctx.settingsSection = section;
  ctx.personaCreating = false;
  ctx.personaEditing = null;
  ctx.personaAccountMenu = null;
  ctx.integrationsExpanded = null;
  // D-39: workspaceRenaming doubles as the inline-rename value buffer; clear it
  // on section switch so returning to Workspace never reopens a stale edit form
  // with uncommitted text from a prior visit.
  ctx.workspaceRenaming = false;
  ctx.workspaceRenameError = null;
  // S8-B2: same D-39-style hygiene for the Organization inline edit form +
  // its single-shot notice (rule #11 — a notice must not pile up across a
  // navigation).
  ctx.orgEditing = false;
  ctx.orgEditError = null;
  ctx.orgNotice = null;
  // U1 (R8): the same D-39-style hygiene for the Account section. The single-
  // shot notice and the in-flight flag must not survive a section switch (rule
  // #11 — a notice must not pile up across a navigation), and a half-typed
  // organization name must not be waiting when the owner comes back. The
  // identity VM / membership / device reads are NOT cleared here: they are
  // re-fetched on section entry by load() below, and blanking them first would
  // make re-entering the section flash an empty account panel over an account
  // that is in fact signed in.
  ctx.cloudIdentityBusy = false;
  ctx.cloudIdentityNotice = null;
  ctx.cloudOrgDraft = '';
  // D-28: drop the cached sheets config (+ derived lastSync) so re-entering
  // connections (OE-U1: its merged App Services section, formerly
  // 'integrations') re-fetches it. Without this, saving a Sheets config and
  // navigating away then back shows the stale config until a full reload.
  // The section loader (load()) re-fetches when state.sheets.config == null.
  if (section === 'connections' && ctx.sheets) {
    ctx.sheets = { ...ctx.sheets, config: null, connection: null, lastSync: null };
  }
  try { localStorage.setItem(SETTINGS_SECTION_KEY, section); } catch (_) { /* ignore */ }
  rerender(ctx);
}

// 2026-09-25 optimize-16 w1e: the Sync now confirm, from the read-only
// sheets:preview dry run. Pure; counts only, never a figure from the data.
export function sheetsSyncConfirmCopy(preview) {
  // The format kernel's count (U+2212 minus, grouped), never a bare toLocaleString.
  const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? fmtCount(v) : null);
  if (!preview || preview.error || !Array.isArray(preview.tabs)) {
    return {
      title: 'Sync to Google Sheets now?',
      message: 'Couldn’t preview the rows this sync would write. It rewrites the shared Audience and Streams tabs for every artist, and the selected artist’s Posts tab.',
      blocked: false,
    };
  }
  if (preview.ok === false && Array.isArray(preview.problems) && preview.problems.length) {
    return {
      title: 'This sync would be refused',
      message: `Nothing would be written: ${preview.problems.length} problem${preview.problems.length === 1 ? '' : 's'} in the rows (first: ${preview.problems[0]}).`,
      blocked: true,
    };
  }
  const lines = [];
  for (const t of preview.tabs) {
    if (!t || !t.name || n(t.rowCount) === null) continue;
    const blank = n(t.blankRows) && t.blankRows > 0 ? ` (${n(t.blankRows)} blank, each with its reason)` : '';
    lines.push(`· ${t.name}: ${n(t.rowCount)} row${t.rowCount === 1 ? '' : 's'}${blank}`);
  }
  for (const v of Array.isArray(preview.postViews) ? preview.postViews : []) {
    if (!v || !v.name || n(v.posts) === null) continue;
    lines.push(`· ${v.name}: ${n(v.posts)} post${v.posts === 1 ? '' : 's'} in ${n(v.tables)} table${v.tables === 1 ? '' : 's'}`);
  }
  const warn = Array.isArray(preview.warnings) && preview.warnings.length ? `\n\n${preview.warnings[0]}` : '';
  return {
    title: 'Sync to Google Sheets now?',
    message: `This rewrites these tabs in the spreadsheet:\n${lines.join('\n')}\n\nNothing is written until you press Sync now.${warn}`,
    blocked: false,
  };
}

const settingsActions = {
  'settings-set-section': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    await _setSettingsSection(ctx, target.dataset.section);
  },

  // U1 (R8) — the topbar account popover's entry point into Settings ›
  // Account (layout/shell.js's accountMenuHtml).
  //
  // It lives HERE, not in account.js, for one concrete reason: this module
  // already imports `navigateTo` statically, and the entry point has to work
  // from ANY route (the popover renders on all of them), so it is a real
  // cross-route navigation rather than the same-route section switch
  // `_setSettingsSection` performs. Registered globally (registerActions in
  // this screen's index.js) under a NEW name — reusing any `team-*` string
  // would be silently shadowed by the Data screen's globally-registered legacy
  // map, which is a documented failure mode of the flat action registry.
  // ── REPAIRED AT THE V5 MERGE (2026-08-22) ────────────────────────────────
  // It arrived writing `ctx.settingsSection`, the LEGACY body's key. That body
  // is unreachable (`stateInit.settingsView` is 'rail'), so both branches
  // landed on the chassis's DEFAULT section and the CTAs that point here —
  // screens/data/team/cloud-view.js's "Open Settings › Account", the sync
  // engine card's — would have navigated to Settings › Organization and shown
  // nothing about the account. Both branches now write `settingsSectionId`,
  // the key the chassis actually resolves against, and set the one-shot
  // `settingsNavigated` bit so arriving reads as an arrival.
  //
  // The topbar account popover does NOT use this action — it uses the shared
  // `route` + `data-section="account"` deep-link (layout/shell.js), which
  // app.js already routes through `isSettingsSection`. This one survives for
  // the cross-screen CTAs that cannot reach a data-route hook, and because
  // those CTAs are pinned by tests/fu-sy-8-team-channels.test.js and
  // tests/sync-engine-card.test.js as "not a dead control".
  'identity-open': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    // Close the popover first: navigateTo re-renders, and a menu left open
    // across the navigation would hang over the destination.
    ctx.accountMenuOpen = false;
    // 1.6 (2026-09-25 optimize-16 w1a): the account panel lives on Team.
    const land = () => {
      ctx.settingsSectionId = 'team';
      ctx.settingsNavigated = true;
      ctx.settingsDisc = {};
      // Persisted for the same reason _setSettingsSection persists: the
      // section the user last chose is the one a reload should land on.
      try { localStorage.setItem(SETTINGS_SECTION_KEY, 'team'); } catch (_) { /* ignore */ }
    };
    if (ctx.route === 'settings') {
      if (resolveSettingsSection(ctx.settingsSectionId) !== 'team') land();
      rerender(ctx);
      return;
    }
    await navigateTo(ctx, 'settings', {
      afterClear: land,
      rerenderWithLoad: () => rerender(ctx),
    });
  },

  // Seam E5 — folded in from app.js's handleAction switch (patchSetting +
  // the settings/sheets IPC-round-trip branches). Behavior unchanged; only
  // the `state` receiver became `ctx` and inline `render()` became
  // `rerender(ctx)` to match this file's dispatch contract.
  'settings-toggle-auto-scrape': async (target, ctx, eventType) => {
    if (eventType !== 'change') return;
    await patchSetting(ctx, { autoScrapeEnabled: !!target.checked });
  },

  // 2026-09-24 optimize-16 C2: 'settings-set-auto-scrape-hour' removed — never
  // emitted; the live hour picker is 'sn-cap-hour' (sections/collector.js).

  'settings-save-secret': async (target, ctx, eventType) => {
    if (eventType !== 'click') return;
    const key = target.dataset.key;
    if (key !== 'apifyToken' && key !== 'youtubeApiKey' && key !== 'facebookAccessToken') return;
    // Paired input is in the same form-row via data-field="secret-input".
    const row = target.closest('[data-secret-row]');
    const input = row ? row.querySelector('input[data-field="secret-input"]') : null;
    const value = input ? String(input.value || '').trim() : '';
    if (!value) {
      showToast('error', 'Enter a new value before saving.');
      rerender(ctx);
      return;
    }
    ctx.settingsBusy = { ...ctx.settingsBusy, [key]: true };
    rerender(ctx);
    try {
      const result = await window.api.settings.patch({ [key]: value });
      if (result && result.success === false) {
        const err = new Error(result.error || 'Could not save secret');
        err.code = result.code || null;
        throw err;
      }
      ctx.settings = await loadSettingsBundle();
      // OE-U1: close the expanded key-entry panel on a successful save — this
      // was integrations.js's behavior (now retired) and the merged Connections
      // App Services card must keep it, or the panel stays open post-save.
      ctx.integrationsExpanded = null;
      showToast('success', 'Saved. The new key is in effect.');
    } catch (error) {
      // fix16 secrets: a key the Keychain can't encrypt is refused, not stored
      // in plaintext — say so plainly instead of "try again".
      const msg = String((error && error.message) || '');
      const refused = (error && /^E_SECRETS_/.test(String(error.code || ''))) || /^Not saved: /.test(msg);
      showToast('error', refused ? msg : 'Couldn’t save that. Try again; if it keeps failing, quit and reopen the app.');
    } finally {
      ctx.settingsBusy = { ...ctx.settingsBusy, [key]: false };
    }
    rerender(ctx);
  },

  // OE-U1: relocated verbatim from the retired screens/settings/integrations.js
  // — toggles the App Services card's inline key-entry panel open/closed.
  'integrations-key-open': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const id = target.dataset.id;
    if (!id) return;
    ctx.integrationsExpanded = ctx.integrationsExpanded === id ? null : id;
    rerender(ctx);
  },
  'integrations-key-cancel': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    ctx.integrationsExpanded = null;
    rerender(ctx);
  },

  // OE-U1: relocated verbatim from the retired screens/settings/integrations.js
  // — Twitch save (Client ID, non-secret, always sent; Client Secret, redacted,
  // only sent when typed so a blank field preserves the saved secret).
  'settings-save-twitch': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const card = target.closest('[data-twitch-card]');
    if (!card) return;
    const idInput = card.querySelector('[data-field="twitch-client-id"]');
    const secretInput = card.querySelector('[data-field="twitch-client-secret"]');
    const clientId = idInput ? String(idInput.value || '').trim() : '';
    const clientSecret = secretInput ? String(secretInput.value || '').trim() : '';
    const patch = { twitchClientId: clientId };
    if (clientSecret) patch.twitchClientSecret = clientSecret;
    ctx.settingsBusy = { ...ctx.settingsBusy, twitchClientSecret: true };
    rerender(ctx);
    try {
      const result = await window.api.settings.patch(patch);
      if (result && result.success === false) throw new Error(result.error || 'Could not save Twitch credentials');
      ctx.settings = await loadSettingsBundle();
      ctx.integrationsExpanded = null;
      showToast('success', 'Saved. Twitch credentials are in effect.');
    } catch (error) {
      showToast('error', `Could not save: ${error.message || error}`);
    } finally {
      ctx.settingsBusy = { ...ctx.settingsBusy, twitchClientSecret: false };
    }
    rerender(ctx);
  },

  'settings-toggle-notifications': async (target, ctx, eventType) => {
    if (eventType !== 'change') return;
    await patchSetting(ctx, { notificationsEnabled: !!target.checked });
  },

  'settings-toggle-check-updates': async (target, ctx, eventType) => {
    if (eventType !== 'change') return;
    await patchSetting(ctx, { checkForUpdates: !!target.checked });
  },

  // D-15: legacy settings-fb-manual-save removed — never emitted by any view
  // in the current renderer; dead code per audit finding D-15.

  'sheets-save-config': async (target, ctx, eventType) => {
    if (eventType !== 'click') return;
    const card = target.closest('[data-sheets-card]');
    if (!card) return;
    const jsonPathInput = card.querySelector('[data-field="sheets-json-path"]');
    const spreadsheetIdInput = card.querySelector('[data-field="sheets-spreadsheet-id"]');
    const cfg = {
      serviceAccountJsonPath: String(jsonPathInput?.value || '').trim(),
      spreadsheetId: String(spreadsheetIdInput?.value || '').trim(),
    };
    ctx.settingsBusy = { ...ctx.settingsBusy, sheetsSave: true };
    rerender(ctx);
    try {
      const result = await window.api.sheets.saveConfig(cfg);
      if (result && result.error) throw new Error(result.error);
      ctx.sheets.config = await window.api.sheets.loadConfig();
      showToast('success', 'Sheets config saved.');
    } catch (error) {
      showToast('error', 'Couldn’t save that. Try again; if it keeps failing, quit and reopen the app.');
    } finally {
      ctx.settingsBusy = { ...ctx.settingsBusy, sheetsSave: false };
    }
    rerender(ctx);
  },

  'sheets-test': async (target, ctx, eventType) => {
    if (eventType !== 'click') return;
    ctx.settingsBusy = { ...ctx.settingsBusy, sheetsTest: true };
    rerender(ctx);
    try {
      const result = await window.api.sheets.testConnection();
      if (result && result.success === false) {
        ctx.sheets.connection = { ok: false, error: result.error };
      } else {
        ctx.sheets.connection = { ok: true, ...result };
      }
    } catch (error) {
      ctx.sheets.connection = { ok: false, error: error.message || String(error) };
    } finally {
      ctx.settingsBusy = { ...ctx.settingsBusy, sheetsTest: false };
    }
    rerender(ctx);
  },

  'sheets-sync-now': async (target, ctx, eventType) => {
    if (eventType !== 'click') return;
    const accountId = ctx.activeArtistId || null;
    // 2026-09-25 optimize-16 w1e: the first-sync dry run. Show what this sync
    // would write (row counts from sheets:preview, read-only) and ask before
    // any write; a refused mirror never reaches the writer.
    ctx.settingsBusy = { ...ctx.settingsBusy, sheetsSync: true };
    rerender(ctx);
    let preview = null;
    try {
      preview = typeof window.api.sheets.preview === 'function' ? await window.api.sheets.preview(accountId) : null;
    } catch (_) { preview = null; }
    const plan = sheetsSyncConfirmCopy(preview);
    const go = await confirmModal({
      title: plan.title,
      message: plan.message,
      confirmLabel: plan.blocked ? 'Close' : 'Sync now',
      cancelLabel: 'Cancel',
    });
    if (!go || plan.blocked) {
      ctx.settingsBusy = { ...ctx.settingsBusy, sheetsSync: false };
      rerender(ctx);
      return;
    }
    try {
      const result = await window.api.sheets.sync(accountId);
      if (result && result.success === false) {
        showToast('error', `Sync failed: ${result.error || 'unknown error'}`);
      } else {
        const results = Array.isArray(result?.results) ? result.results : [];
        const ok = results.filter((r) => r.ok).length;
        const failed = results.length - ok;
        ctx.sheets.lastSync = { at: new Date().toISOString(), results };
        showToast(failed > 0 ? 'error' : 'success', failed > 0
            ? `Synced ${ok} of ${results.length}, ${failed} failed.`
            : `Synced ${ok} artist${ok === 1 ? '' : 's'} to Sheets.`);
      }
    } catch (error) {
      showToast('error', 'Couldn’t sync to Google Sheets. Check this Mac is online, then try Sync now again.');
    } finally {
      ctx.settingsBusy = { ...ctx.settingsBusy, sheetsSync: false };
    }
    rerender(ctx);
  },

  // D-14: legacy sheets-toggle-auto-sync removed — registered in
  // screens/settings/export-sync.js; the registry dispatcher wins.

  // 2026-09-24 optimize-16 C2: 'settings-fb-manual-remove' removed — no view emits it.

  // OE-U1: relocated verbatim from the retired screens/settings/integrations.js.
  // These render as `<button role="switch">` via settingToggle() (click-based,
  // NOT a native checkbox's change event) — the toggle state is the CURRENT
  // ctx.settings value's negation, not target.checked. A `!== 'change'` guard
  // here would silently no-op every click; must gate on click instead.
  'settings-toggle-creative-enabled': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const next = !(ctx.settings && ctx.settings.creativeAnalysisEnabled === true);
    try {
      const result = await window.api.settings.patch({ creativeAnalysisEnabled: next });
      if (result && result.success === false) throw new Error(result.error || 'Could not update');
      ctx.settings = await loadSettingsBundle();
    } catch (error) {
      showToast('error', `Could not update: ${error.message || error}`);
    }
    rerender(ctx);
  },
  'settings-toggle-creative-auto-queue': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const next = !(ctx.settings && ctx.settings.creativeAnalysisAutoQueue === true);
    try {
      const result = await window.api.settings.patch({ creativeAnalysisAutoQueue: next });
      if (result && result.success === false) throw new Error(result.error || 'Could not update');
      ctx.settings = await loadSettingsBundle();
    } catch (error) {
      showToast('error', `Could not update: ${error.message || error}`);
    }
    rerender(ctx);
  },

  'settings-install-update': async (target, ctx, eventType) => {
    try {
      const result = await window.api.app.installUpdate();
      if (result && result.ok === false) {
        // The install gate's UPDATES_DISABLED refusal is a STATE, not a
        // transient error: "try again later" is false — trying again later
        // changes nothing while the switch is on. Say what is actually true and
        // use main's own words, so the app never has two answers.
        if (result.code === UPDATES_DISABLED_CODE) {
          showToast('info', updatesDisabledText(result));
        } else {
          showToast('error', 'Couldn’t install the update. Choose Check for updates to download it again, then restart.');
        }
        rerender(ctx);
      }
    } catch (error) {
      showToast('error', 'Couldn’t install the update. Choose Check for updates to download it again, then restart.');
      rerender(ctx);
    }
  },

  // 2026-09-24 optimize-16 C2: dead 'settings-open-releases' removed (never emitted).

  'settings-check-update': async (target, ctx, eventType) => {
    try {
      showToast('info', 'Checking for updates…');
      rerender(ctx);
      const result = await window.api.app.checkUpdate();
      ctx.updaterStatus = await window.api.app.updaterStatus().catch(() => null);
      // main's triggerUpdateCheck resolves to a typed result. When updates are
      // switched off it carries skipped:true + code UPDATES_DISABLED and NO
      // check was made — reporting "Update check complete." there would be the
      // UI asserting something that did not happen.
      if (result && result.code === UPDATES_DISABLED_CODE) {
        showToast('info', updatesDisabledText(result));
      } else if (result && (result.state === 'error' || result.ok === false)) {
        // A check that RAN and FAILED. Ordered after the disabled branch on
        // purpose: the disabled payload is also ok:false, and it is a state,
        // not a failure. Everything else that reports ok:false or an explicit
        // error state did fail, and saying "Update check complete." there is
        // the defect this branch exists to close.
        showToast('error', updateCheckFailedText(result));
      } else if (result && result.skipped === true) {
        showToast('info', typeof result.message === 'string' && result.message
          ? result.message
          : 'No update check was made.');
      } else if (result && result.checked === false) {
        showToast('info', typeof result.message === 'string' && result.message
          ? result.message
          : 'This build has no automatic update feed, so nothing was checked.');
      } else {
        showToast('success', 'Update check complete.');
      }
    } catch (error) {
      showToast('error', 'Could not check for updates right now.');
    }
    rerender(ctx);
  },

  'settings-export-setup': async (target, ctx, eventType) => {
    try {
      const result = await window.api.setup.exportProfile();
      if (result?.canceled) return;
      if (result?.ok) {
        showToast('success', `Exported ${result.accounts} artist${result.accounts === 1 ? '' : 's'} to ${result.path}`);
      } else {
        showToast('error', `Export failed: ${result?.error || 'unknown error'}`);
      }
    } catch (error) {
      showToast('error', 'Couldn’t export. Choose a folder this Mac can write to, then try again.');
    }
    rerender(ctx);
  },

  'settings-import-setup': async (target, ctx, eventType) => {
    try {
      const result = await window.api.setup.importProfile();
      if (result?.canceled) return;
      if (result?.ok) {
        const createdCount = result.created?.length || 0;
        const skippedCount = result.skipped?.length || 0;
        const parts = [`Imported ${createdCount} artist${createdCount === 1 ? '' : 's'}`];
        if (skippedCount > 0) parts.push(`skipped ${skippedCount} (duplicate names)`);
        showToast('success', parts.join(' · '));
        // refreshWorkspace() in app.js: re-fetch the workspace VM and
        // reconcile activeArtistId if the prior active artist no longer
        // exists in the refreshed roster.
        ctx.workspace = await loadWorkspaceVM();
        if (!ctx.activeArtistId || !ctx.workspace.artists.find((artist) => artist.id === ctx.activeArtistId)) {
          ctx.activeArtistId = ctx.workspace.activeArtistId;
        }
        await loadRouteData();
      } else {
        showToast('error', `Import failed: ${result?.error || 'unknown error'}`);
      }
    } catch (error) {
      showToast('error', 'Couldn’t import that file. Choose a setup file exported from Fanmetrics, then try again.');
    }
    rerender(ctx);
  },

  'settings-export-workspace': async (target, ctx, eventType) => {
    try {
      // 2026-09-25 optimize-16 w1e (decision 18, fix round): the one export
      // door that carries board.json (this Mac's Today layout and pins).
      const result = await exportWorkspaceWithBoard();
      if (result?.canceled) return;
      if (result?.ok) {
        const files = result.counts?.files ?? '?';
        const done = `Exported workspace (${files} file${files === 1 ? '' : 's'}) to ${result.path}`;
        // Audit fix 2026-09-25 (L3): a board that failed its check was left
        // out; the database still exported, and the owner hears why.
        if (result.boardSkipped) {
          showToast('warn', `${done}. The Today layout and pins were left out: ${result.boardSkipped}`);
        } else {
          showToast('success', done);
        }
      } else {
        showToast('error', `Workspace export failed: ${result?.error || 'unknown error'}`);
      }
    } catch (error) {
      showToast('error', 'Couldn’t export the workspace. Choose a folder this Mac can write to, then try again.');
    }
    rerender(ctx);
  },

  'settings-import-workspace': async (target, ctx, eventType) => {
    try {
      // Audit fix 2026-09-25 (store L3): hand main THIS Mac's board so the
      // optional safety backup carries the layout the import replaces.
      let mine = null;
      try { mine = boardSnapshot(); } catch (_) { mine = null; }
      const result = mine
        ? await window.api.workspaceTransfer.import({ board: mine })
        : await window.api.workspaceTransfer.import();
      if (result?.canceled) return;
      if (result?.ok) {
        // 2026-09-25 optimize-16 w1e (decision 18, fix round): put the
        // bundle's Today layout and pins back on this Mac before the relaunch.
        // Unknown keys are ignored; an older bundle (no board) keeps this
        // Mac's own layout. The restore is all-or-nothing (pins-adapter).
        // Audit fix M1: the write reaches disk only when main flushes local
        // storage just before the restart, so the toast promises the restart,
        // not a restore that has already landed.
        let restored = 0;
        let restoreFailed = false;
        try { restored = restoreBoardSnapshot(result.board); } catch (_) { restored = 0; restoreFailed = true; }
        const parts = ['Workspace imported — app will restart in a moment.'];
        if (restored > 0) parts.push('The Today layout and pins from the export will be restored when the app restarts.');
        else if (restoreFailed) parts.push('The Today layout and pins in the export couldn’t be written on this Mac, so it keeps its own.');
        if (result.backupPath) parts.push(`Safety backup saved to ${result.backupPath}.`);
        parts.push('Browser sessions on this machine were preserved.');
        parts.push('API keys were cleared — re-enter them after restart.');
        showToast('success', parts.join(' '));
      } else {
        showToast('error', `Workspace import failed: ${result?.error || 'unknown error'}`);
      }
    } catch (error) {
      showToast('error', 'Couldn’t import the workspace. Choose a workspace file exported from Fanmetrics, then try again.');
    }
    rerender(ctx);
  },
};

// Merged action map. Section-owned actions + the section switch. Object spread
// is a flat merge; the keys are disjoint across sections by design (verified by
// the screen's own test), so order does not matter.
//
// TASK 8-SHELL-REDO: scrapingActions/exportSyncActions removed — those
// sections' controls are merged into the Data screen; their action sets are
// registered there now (see 'bodies' file-ownership bucket), not here.
export const actions = {
  ...settingsActions,
  ...personasActions,
  ...connectionsActions,
  ...appearanceActions,
  // 1.9 Task 9: the one Liveliness handler, global because the Customizer
  // and the appearance panel open over every route.
  ...livelinessActions,
  ...workspaceActions,
  ...organizationActions,
  // U1 (R8): every key here is a NEW `identity-*` name — none of them collide
  // with the legacy `team-*` map the Data screen registers globally.
  ...accountActions,
};

// TASK 8-SHELL-REDO: route-scoped 'subbar-select' — the section rail's new
// home is the topbar subbar (Zone 2), not a local nav rail. Delegates to the
// SAME `_setSettingsSection` the retained 'settings-set-section' click
// action uses — behavior is byte-identical, only the dataset attribute read
// (data-segment, per layout/shell.js's renderSubbar) differs from the old
// nav button's data-section. Route-scoped (not a flat registerActions() call)
// because 'subbar-select' is a shared action name every subbar-hosting screen
// registers with its own dataset contract — see screens/data/handlers.js's
// own `routeActions` header comment for the exact collision this avoids.
export const routeActions = {
  'subbar-select': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    await _setSettingsSection(ctx, target.dataset.segment);
  },
  // ── U-70 · THE PORTED CHASSIS ───────────────────────────────────────────
  //
  // SETTINGS-REFINED.html:1079-1086 registers FOUR data-action values —
  // `rail` · `toggle` · `disc` · `noop`. THREE of them are here, and the
  // fourth is deliberately absent:
  //
  //   rail    section navigation. THE ONLY THING THAT SETS `settingsNavigated`.
  //   disc    a disclosure. Does NOT set it — a disclosure is a value change.
  //   toggle  OWNED BY THE SECTION THAT OWNS THE SETTING, not by the chassis.
  //           O18: in the port a control is real and IPC-backed, so which
  //           channel a switch writes is a fact about that section. A generic
  //           chassis-level `toggle` would either be a fake (writing nothing,
  //           the exact defect O18 exists to close) or would swallow ten
  //           sections' handlers. Every `tog()` therefore carries its
  //           section's own action name, and this file registers none.
  //   noop    DOES NOT SURVIVE THE PORT — O18, verbatim: "in the port these
  //           become real IPC-backed controls and the banner does not
  //           survive. Where no real channel exists, the control renders in
  //           its typed state — it does NOT become a fake working control."
  //           `row.js`'s primitives require an `action` and return '' without
  //           one, so a dead affordance cannot be emitted by accident.
  //
  // These names are ROUTE-SCOPED (registerRouteActions('settings', …)), which
  // is what lets the port keep the artifact's own bare verbs — `rail`,
  // `disc` — without them colliding globally with another screen's.
  //
  // Both are one-line state mutations plus a re-render through the SHARED
  // scroll-preserving hook (REWIRE rules 1 & 2 — never a second render loop).
  rail: async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    // A retired id (a link that still says data-id="account") resolves to its
    // home; the stored key is always the canonical one.
    const id = resolveSettingsSection(target.dataset.id);
    if (!id) return;
    if (resolveSettingsSection(ctx.settingsSectionId) === id) return;
    ctx.settingsSectionId = id;
    // ONE-SHOT. Read and cleared by the render (screens/settings/index.js), the
    // same posture as `state.notice`, so the entry animation belongs to this
    // navigation and to no repaint after it. This is the whole of the
    // artifact's `render(navigated)` rule.
    ctx.settingsNavigated = true;
    // Arriving at a section closes whatever disclosure the previous one had
    // open: a disclosure is a question about the section you were reading.
    ctx.settingsDisc = {};
    // ── PERSIST (live-QA, Personas) ────────────────────────────────────────
    // The section the user last chose is the one a reload should land on —
    // exactly the reason `identity-open` above already persists this key. The
    // rail never did, so every boot landed on SETTINGS_DEFAULT_SECTION no
    // matter where the user had been. Same key as the legacy body's, because
    // the two vocabularies OVERLAP rather than compete: the chassis restores
    // it through `isSettingsSection` (screens/settings/index.js's stateInit)
    // and the legacy body through its own Set, so a value that means nothing
    // to one of them simply leaves that one on its default.
    try { localStorage.setItem(SETTINGS_SECTION_KEY, id); } catch (_) { /* ignore */ }
    // ── THE DATA DOOR (live-QA, Personas) ──────────────────────────────────
    // A rail move changes which section's read model is needed, and the
    // registry's `load` door is what fetches it (view.js's
    // loadSettingsSection runs ONLY the active section's loader). Without
    // this await, the first paint of the new section drew its EMPTY_VM and
    // the real rows only arrived on whatever later pass happened to re-run
    // the route loader — which reads, for a section like Personas, as "you
    // have no personas". Awaiting here means the section is never painted
    // before its own data is on `state`. loadSettingsSection swallows a
    // throwing loader, so a failed fetch still lands on the section with its
    // own honest absent state rather than taking the rail down.
    await loadSettingsSection(ctx);
    // Render-only: the chassis spine (`settingsChassis`) is a ROUTE-entry
    // fact, and a rail move is not a route entry — re-running the whole route
    // loader here would re-fetch the active section a second time for nothing.
    if (typeof ctx._render === 'function') ctx._render();
    else rerender(ctx);
    _planeToTop();
  },
  disc: async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const id = target.dataset.id;
    if (!id) return;
    const open = (ctx.settingsDisc && typeof ctx.settingsDisc === 'object') ? ctx.settingsDisc : {};
    // Immutable-style mutation (renderer rule 3).
    ctx.settingsDisc = { ...open, [id]: !open[id] };
    // NOT a navigation: `settingsNavigated` is untouched, so the pane repaints
    // still and holds its scroll offset.
    rerender(ctx);
  },
};

// ── §5.9 "Couldn't read this setting · Retry" (2026-09-25 optimize-16 w1a,
// fix round). Every failed-read row carries one Retry (row.js `unreadRow`). It
// drops the cached settings bundle — the only read the route loader caches —
// and re-runs the route loader, which re-reads the chassis spine and the open
// page's own loader. A read that fails again lands on the same row again.
routeActions['sn-retry-read'] = async (_target, ctx, eventType) => {
  if (eventType && eventType !== 'click') return;
  ctx.settings = null;
  if (typeof ctx._rerenderWithLoad === 'function') {
    await ctx._rerenderWithLoad();
    return;
  }
  await load(ctx);
  if (typeof ctx._render === 'function') ctx._render();
};

// ── §5.9 THEME TILES: "radiogroup with arrow keys" (fix round) ─────────────
// The tiles (sections/appearance.js) carry ONE tab stop — the chosen tile has
// tabindex 0, the others -1 — and the arrows move the choice, as a native
// radio group does: Left/Up the previous tile, Right/Down the next (wrapping),
// Home the first, End the last. Moving chooses (the tile's own delegated
// `ap-theme` click), and focus is put back on the chosen tile after the
// re-render replaces it. Bound once at the document and scoped to
// `.sn-themes [role="radio"]`, the same posture as screens/today/handlers.js's
// task field, because the pane's markup is replaced on every render.

/** The tile index an arrow key moves to, or -1 when the key is not ours. */
export function nextRadioIndex(key, index, count) {
  if (!Number.isInteger(count) || count <= 0) return -1;
  const i = Number.isInteger(index) && index >= 0 ? index : 0;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown': return (i + 1) % count;
    case 'ArrowLeft':
    case 'ArrowUp': return (i - 1 + count) % count;
    case 'Home': return 0;
    case 'End': return count - 1;
    default: return -1;
  }
}

function _refocusTile(doc, value) {
  const find = () => {
    const tiles = doc.querySelectorAll ? doc.querySelectorAll('.sn-themes [role="radio"], .apm-gts [role="radio"]') : [];
    for (const el of tiles) {
      if (el.dataset && el.dataset.value === value) {
        if (doc.activeElement !== el && typeof el.focus === 'function') el.focus();
        return;
      }
    }
  };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => requestAnimationFrame(find));
  } else {
    setTimeout(find, 0);
  }
}

export function onSettingsKeydown(e) {
  const t = e && e.target && typeof e.target.closest === 'function'
    ? e.target.closest('.sn-themes [role="radio"], .apm-gts [role="radio"]')
    : null;
  if (!t) return false;
  const group = t.closest('.sn-themes, .apm-gts');
  const tiles = group ? Array.prototype.slice.call(group.querySelectorAll('[role="radio"]')) : [];
  const n = nextRadioIndex(e.key, tiles.indexOf(t), tiles.length);
  if (n < 0) return false;
  if (typeof e.preventDefault === 'function') e.preventDefault();
  const next = tiles[n];
  tiles.forEach((el) => { el.tabIndex = el === next ? 0 : -1; });
  if (typeof next.focus === 'function') next.focus();
  const value = next.dataset ? next.dataset.value : null;
  if (next.getAttribute && next.getAttribute('aria-checked') !== 'true' && typeof next.click === 'function') {
    next.click();
  }
  const doc = next.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (doc && value) _refocusTile(doc, value);
  return true;
}

let _keysInstalled = null;
export function installSettingsKeys(doc) {
  if (!doc || typeof doc.addEventListener !== 'function' || _keysInstalled === doc) return;
  _keysInstalled = doc;
  doc.addEventListener('keydown', onSettingsKeydown);
}
if (typeof document !== 'undefined') installSettingsKeys(document);

// Route loader — mirrors the legacy app.js settings load branch + adds the
// per-section data each section needs:
//   - always: settings bundle (loadSettingsIfNeeded)
//   - personas:   personas VM for the active artist (via personas-adapter)
//   - connections: sheets config (linked name + auto-sync state) (OE-U1:
//     Connections' merged App Services section needs the same sheets config
//     the old Integrations section did)
export async function load(state) {
  try { initPopover(); } catch (_) { /* non-fatal: the ⓘ stays closed */ }
  // loadSettingsIfNeeded(): only fetch the (cached) settings bundle once.
  if (!state.settings) {
    state.settings = await loadSettingsBundle().catch(() => ({}));
  }

  // U-70 · THE PORTED CHASSIS' SPINE. Behind the same strangler seam as the
  // render branch (screens/settings/index.js), so this is inert while
  // `settingsView` is the seeded `null` and costs the live body nothing.
  //
  // This exists so that the seam's swap really is ONE LINE. The chassis
  // renders honestly against a null VM, but a chassis whose spine is never
  // loaded would make every section that asks the spine for the caller's role
  // or the workspace payload read "not captured" forever — an absent state
  // that is a wiring gap wearing an honest state's clothes, which is worse
  // than a visible break. Loaded on every settings pass while the seam is
  // flipped (not `if (!state.settingsChassis)`): role and orgMode are
  // permission facts, and a stale cached permission is the one value on this
  // surface that must never survive a re-entry.
  if (state.settingsView === 'rail') {
    state.settingsChassis = await loadSettingsChassisVM().catch(() => null);
    // …then the ACTIVE section's own read model, through the registry's data
    // door. The chassis cannot know what section §7 needs; the section does.
    await loadSettingsSection(state);
    return;
  }

  const section = state.settingsSection;

  if (section === 'personas') {
    if (state.activeArtistId) {
      // DEEP-015: drop a slow personas fetch for the prior artist rather than
      // overwrite the newly-switched-to artist's persona list.
      const loadArtist = state.activeArtistId;
      const personas = await loadPersonasVM(state.activeArtistId).catch(() => ({ personas: [] }));
      if (state.activeArtistId !== loadArtist) return;
      state.personas = personas;
    } else {
      state.personas = { personas: [] };
    }
    return;
  }

  if (section === 'connections') {
    await loadConnections(state);
    // OE-U1: the merged App Services section (formerly Settings ›
    // Integrations) needs the sheets config too — same cache-unless-
    // invalidated posture the old 'integrations' branch used below.
    if ((state.sheets.config == null) && window.api?.sheets?.loadConfig) {
      state.sheets.config = await window.api.sheets.loadConfig().catch(() => null);
      if (state.sheets.config && state.sheets.config.lastSync && state.sheets.lastSync == null) {
        state.sheets.lastSync = state.sheets.config.lastSync;
      }
    }
    return;
  }

  if (section === 'workspace') {
    // #20: re-fetch the workspace VM so state.workspace.name / .timezone reflect
    // the value just written by settings.patch. Without this, _rerenderWithLoad()
    // rebuilds the view from a stale state.workspace and the in-place control shows
    // the OLD value until a full reload (the write itself persisted correctly).
    state.workspace = await loadWorkspaceVM().catch(() => state.workspace);
    // Load the updater status snapshot so the Software Updates card shows the
    // current mode, version, and whether a token is active.
    if (typeof window !== 'undefined' && window.api && window.api.app && typeof window.api.app.updaterStatus === 'function') {
      state.updaterStatus = await window.api.app.updaterStatus().catch(() => null);
    }
    return;
  }

  if (section === 'account') {
    // U1 (R8). Always re-fetch on entry, same posture as workspace/
    // organization below: the cloud identity can change from outside this
    // screen (a token expiring, another device taking the evidence-writer
    // designation, a sign-out in a second window), and a cached VM would let
    // the section state something that stopped being true. reloadIdentity
    // never throws and never returns null — an absent API and a refusing main
    // process both resolve to a renderable VM, so this cannot leave the
    // section stuck on its pre-fetch placeholder.
    await reloadIdentity(state);
    return;
  }

  if (section === 'organization') {
    // Always re-fetch on entry (not "only if null") — an admin who just
    // edited the identity in a prior visit and navigated away, then back,
    // must see the current saved value, not a stale cached copy (same
    // "always re-fetch on section entry" posture as workspace above, not the
    // "cache unless explicitly invalidated" posture sheets config uses).
    state.organization = await loadOrganizationVM().catch(() => state.organization ?? null);
  }
}
