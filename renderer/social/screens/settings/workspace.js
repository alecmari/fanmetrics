// screens/settings/workspace.js — Settings · Workspace.
//
// REAL:
//   - Artists roster from the workspace VM (state.workspace.artists), each row
//     opening the existing artist drawer to edit / re-auth browser sessions
//     (open-edit-artist) + an "Add artist" button (open-add-artist). The drawer
//     itself is reused as-is (renderer/social/layout/artist-drawer.js) — this
//     screen only triggers it.
//   - Workspace name inline rename: clicking "Rename" enters an edit state
//     (input prefilled with the current name); Save patches settings.workspaceName;
//     Cancel returns to read view. On save the workspace read model re-surfaces
//     the new name (workspace.name) after the settings bundle reloads.
//   - Time zone picker: a <select> of IANA zone ids sourced from
//     Intl.supportedValuesOf('timeZone') (Chromium ≥ 99). Preselected to the
//     saved workspace.timezone (or host local when unset). On change, patches
//     settings.workspaceTimezone.
//
// DECISIONS:
//   - Members (Q43): a single DERIVED "You · <role>" row from workspace.user +
//     an "Organization preview" note. We do NOT fabricate member rows — the read
//     model only knows the current user.
//   - Plan badge (Q44): DROPPED — no billing/plan backend exists.
//   - Workspace name (Q45): store field now exists (workspaceName in settings).
//     The workspaceName() helper reads workspace.name (from the workspace read
//     model) and falls back to "Workspace" (never the brand). After a rename the
//     workspace VM is refreshed via _rerenderWithLoad.
//   - Timezone list: Intl.supportedValuesOf is gated; if the API is unavailable
//     (pre-Chromium-99) we fall back to a curated list of ~40 common IANA zones.
import { icon } from '../../icons.js';
import { escapeHtml, getInitials } from '../../lib.js';
import { settingToggle } from '../../views/settings-shell.js';
import { section } from '../../components/section-grammar.js';
import { select } from '../../components/controls.js';
import { loadSettingsBundle } from '../../adapters/accounts-adapter.js';
// OBS-RM / handoff D3: the imported-snapshot honesty line is ONE exported
// constant, printed here and on Settings › Sync's "Received evidence" panel.
// Two hand-typed copies is how two surfaces come to make slightly different
// promises about the same file.
import { IMPORTED_SNAPSHOT_NOTE } from '../../adapters/observations-adapter.js';

import { showToast } from '../../core/toast.js';
import { describeUpdateCheck } from '../../adapters/update-check-result.js';
// The workspace read model exposes workspace.name (null when no name is set or
// the stored name equals "fanmetrics"). Resolve a safe display name:
// NEVER the brand string "Fanmetrics".
function workspaceName(workspace) {
  const candidate = workspace && typeof workspace.name === 'string' ? workspace.name.trim() : '';
  if (candidate && candidate.toLowerCase() !== 'fanmetrics') return candidate;
  return 'Workspace';
}

// IANA timezone list for the picker. Prefers Intl.supportedValuesOf (Chromium ≥ 99).
// Falls back to a curated list covering the most common zones so the control is
// always populated. Values are valid IANA ids the backend validates with
// Intl.DateTimeFormat.
function getTimezoneList() {
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.supportedValuesOf === 'function') {
      return Intl.supportedValuesOf('timeZone');
    }
  } catch (_) { /* ignore — fall through to curated list */ }
  // Curated fallback (common zones, valid IANA ids). Sorted alphabetically.
  return [
    'Africa/Cairo', 'Africa/Johannesburg', 'Africa/Lagos', 'Africa/Nairobi',
    'America/Anchorage', 'America/Bogota', 'America/Buenos_Aires',
    'America/Chicago', 'America/Denver', 'America/Edmonton',
    'America/Lima', 'America/Los_Angeles', 'America/Mexico_City',
    'America/New_York', 'America/Phoenix', 'America/Santiago',
    'America/Sao_Paulo', 'America/Toronto', 'America/Vancouver',
    'Asia/Bangkok', 'Asia/Dhaka', 'Asia/Dubai', 'Asia/Hong_Kong',
    'Asia/Jakarta', 'Asia/Karachi', 'Asia/Kolkata', 'Asia/Kuala_Lumpur',
    'Asia/Manila', 'Asia/Seoul', 'Asia/Shanghai', 'Asia/Singapore',
    'Asia/Taipei', 'Asia/Tehran', 'Asia/Tokyo',
    'Atlantic/Azores', 'Australia/Brisbane', 'Australia/Melbourne',
    'Australia/Perth', 'Australia/Sydney',
    'Europe/Amsterdam', 'Europe/Athens', 'Europe/Berlin',
    'Europe/Brussels', 'Europe/Bucharest', 'Europe/Copenhagen',
    'Europe/Dublin', 'Europe/Helsinki', 'Europe/Istanbul',
    'Europe/Kiev', 'Europe/Lisbon', 'Europe/London',
    'Europe/Madrid', 'Europe/Moscow', 'Europe/Oslo',
    'Europe/Paris', 'Europe/Prague', 'Europe/Rome',
    'Europe/Sofia', 'Europe/Stockholm', 'Europe/Warsaw',
    'Europe/Zurich', 'Pacific/Auckland', 'Pacific/Honolulu',
    'UTC',
  ];
}

// Build the timezone dropdown. current is the saved IANA string or null.
// The first option is always "Host local time" (value "").
function timezoneSelect(current) {
  const zones = getTimezoneList();
  const options = [
    { value: '', label: 'Host local time' },
    ...zones.map((z) => ({ value: z, label: z })),
  ];
  return select('workspace-set-timezone', options, current || '', { ariaLabel: 'Time zone', size: 'sm' });
}

// NEVER PRINT THE SAME STRING TWICE (QA fix, PX-empty-13).
//
// The caption beside the picker used to echo the picker's own selected label —
// "America/New_York" sitting next to a select already reading "America/New_York"
// (and on the edge dataset, "Host local time" twice). One fact, rendered twice,
// in the same row: pure noise, and it reads as a rendering bug.
//
// The slot is worth keeping, so it now carries what the zone id does NOT tell
// you: what time it currently is there, and the UTC offset in force. For the
// host-local default it names the zone the host actually resolved to — again
// information the control itself does not show. Returns null when the platform
// gives us nothing to say, in which case the caption is omitted entirely rather
// than padded.
function timezoneHint(tz) {
  try {
    if (!tz) {
      const host = Intl.DateTimeFormat().resolvedOptions().timeZone;
      return host ? `Following this Mac · ${host}` : null;
    }
    const now = new Date();
    const time = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hour: 'numeric', minute: '2-digit',
    }).format(now);
    const offset = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, timeZoneName: 'shortOffset',
    }).formatToParts(now).find((part) => part.type === 'timeZoneName');
    return offset ? `${time} there · ${offset.value}` : `${time} there`;
  } catch {
    return null;
  }
}

export function renderSettingsWorkspace(state, ctx = {}) {
  const workspace = ctx.workspace || state.workspace || {};
  const artists = Array.isArray(workspace.artists) ? workspace.artists : [];
  const user = workspace.user || { name: 'You', role: 'Admin' };
  const role = user.role || 'Admin';
  const name = workspaceName(workspace);
  // §8 General-card settings come from the (redacted) settings bundle, always
  // loaded onto state.settings by the Settings route loader. ctx===state today;
  // read ctx-first to stay correct if ctx ever becomes a snapshot.
  const s = ctx.settings || state.settings || {};
  // D-06: workspaceRenaming / workspaceRenameError are now in the state
  // initializer and threaded into the centrally-built ctx — read ctx-only. The
  // former `ctx.x || state.x` double-read was a defensive mask for the missing
  // ctx threading, which the spine fixed.
  //
  // D-39: workspaceRenaming doubles as the edit-mode flag AND the live input
  // buffer. `false` = read view; an object `{ value }` = edit view (truthy, so
  // the boolean check below still works). The typed value is persisted in state
  // on every input event so a render between keypress and Save can't lose it —
  // Save reads state, not the DOM. We avoid changing the threaded key set
  // (which would require an app.js edit + risk the ctx-rebuild dead-control
  // gotcha) by carrying the buffer inside the already-threaded key.
  const renaming = !!ctx.workspaceRenaming;
  const renameError = ctx.workspaceRenameError || null;
  // Live input value: the tracked buffer when present, else the current name as
  // the initial prefill. Tracking starts as a string copy of the name (set by
  // workspace-rename-start), so `editValue` is a string here.
  const editValue = (renaming && typeof ctx.workspaceRenaming === 'object'
    && typeof ctx.workspaceRenaming.value === 'string')
    ? ctx.workspaceRenaming.value
    : name;
  // workspace.timezone from the workspace read model (null = use host local time).
  const currentTz = (workspace && typeof workspace.timezone === 'string' && workspace.timezone.trim())
    ? workspace.timezone.trim()
    : null;

  // ── Name field: read view OR inline edit form ──
  const nameField = renaming
    ? `<div class="ws-field">
        <label for="ws-rename-input">Workspace name</label>
        <div class="row-flex gap10">
          <input id="ws-rename-input" class="ws-rename-input" type="text" maxlength="200"
            data-action="workspace-rename-input"
            value="${escapeHtml(editValue)}"
            autocomplete="off" />
          <button class="btn primary sm" data-action="workspace-rename-save">Save</button>
          <button class="btn sm" data-action="workspace-rename-cancel">Cancel</button>
        </div>
        ${renameError ? `<div class="sm set-foot set-error-text">${escapeHtml(renameError)}</div>` : ''}
      </div>`
    : `<div class="ws-field">
        <label>Workspace name</label>
        <div class="row-flex gap10">
          <div class="ws-input">${escapeHtml(name)}</div>
          <button class="btn-accent-text" data-action="workspace-rename-start">Rename</button>
        </div>
      </div>`;

  // ── Timezone field: real <select> ──
  // E-13: the control's accessible name comes from timezoneSelect()'s ariaLabel
  // ('Time zone') — the select widget renders a self-named role="combobox", so
  // this visible <label> is a styled caption, not an orphan over an unnamed
  // control (there's no plain form element a `for` can target).
  const tzHint = timezoneHint(currentTz);
  const tzField = `<div class="ws-field">
    <label>Time zone</label>
    <div class="row-flex gap10">
      ${timezoneSelect(currentTz)}
      ${tzHint ? `<span class="muted sm">${escapeHtml(tzHint)}</span>` : ''}
    </div>
  </div>`;

  // ── Workspace card ──
  const wsCard = section({
    id: 'set-workspace',
    title: 'Workspace',
    body: `
    <div class="ws-row">
      <span class="ws-logo">${escapeHtml(getInitials(name))}</span>
      <div class="ws-fields">
        ${nameField}
        ${tzField}
      </div>
    </div>`,
  });

  // ── General card (§8 — REAL: notificationsEnabled + checkForUpdates) ──
  // Both keys live in ALLOWED_SETTINGS_KEYS (validate.js) and are stored as
  // booleans in the redacted settings bundle. Default-off (undefined → false):
  // a notification/update preference shouldn't silently be on until opted in.
  const notificationsOn = s.notificationsEnabled === true;
  const checkUpdatesOn = s.checkForUpdates === true;
  const generalCard = section({
    id: 'set-general',
    title: 'General',
    // UNIT 8R (item D): the two caption paragraphs that used to hang under
    // these rows are gone. Each one only named its own toggle's trigger, so
    // the fact rides on the toggle itself as hover/AT disclosure (`title=`,
    // passed through settingToggle's raw dataAttrs slot) instead of a
    // sentence under the section title.
    body: `
    <div class="set-row"><span>Desktop notifications</span>${settingToggle(notificationsOn, 'settings-toggle-notifications', 'Desktop notifications', 'title="Notifies you when a sweep finishes or an anomaly is detected."')}</div>
    <div class="set-row"><span>Check for updates automatically</span>${settingToggle(checkUpdatesOn, 'settings-toggle-check-updates', 'Check for updates automatically', 'title="Checks periodically for a new app version and tells you when one is available."')}</div>`,
  });

  // ── Artists roster (REAL — opens the artist drawer) ──
  const artistsCard = section({
    id: 'set-artists',
    title: 'Artists',
    control: `<button class="btn primary sm" data-action="open-add-artist">${icon('plus', { size: 13 })} Add artist…</button>`,
    body: `
    ${artists.length
      ? artists.map((a) => `
        <div class="mem-row">
          <span class="avatar-chip mem-avatar" style="--av-h:${Number(a.hue) || 265}">${escapeHtml(a.initials || getInitials(a.name))}</span>
          <div class="mem-info"><div class="mem-name">${escapeHtml(a.name)}</div><div class="muted sm">${/* optimize-16 w0-3 (2026-09-25), owner decision 10: no cross-platform reach total — the row states its account count only, never a summed or a made-up "0 reach". 2026-09-25 optimize-16 w2b1 (u210, decision 21): "accounts", the Roster and Accounts & history word; Edit… opens that sheet and the weekly numbers live on Roster. */''}${Number(a.platformCount) || 0} account${Number(a.platformCount) === 1 ? '' : 's'}</div></div>
          <button class="btn ghost sm" data-action="route" data-route="roster" aria-label="See ${escapeHtml(a.name)} on Roster">Roster</button>
          <button class="btn sm" data-action="open-edit-artist" data-artist-id="${escapeHtml(a.id)}" aria-label="Edit ${escapeHtml(a.name)}: accounts and history">Edit…</button>
        </div>`).join('')
      : '<div class="muted sm">No artists yet.</div>'}`,
  });

  // ── Members (Q43 — single derived "You · role" row, NO fabricated members) ──
  const membersCard = section({
    id: 'set-members',
    title: 'Members',
    body: `
    <div class="mem-row">
      <span class="ws-logo sm">${escapeHtml(getInitials(user.name || 'You'))}</span>
      <div class="mem-info"><div class="mem-name">${escapeHtml(user.name || 'You')}</div><div class="muted sm">${escapeHtml(role)}</div></div>
      <span class="src-pill src-accent">${escapeHtml(role)}</span>
    </div>
    <p class="muted sm set-foot">You're the only member of this workspace. Team member management arrives with the Organization preview.</p>`,
  });

  // ── Data card (workspace transfer) ──
  // Backend handlers: 'settings-export-workspace' and 'settings-import-workspace'
  // are wired in screens/settings/handlers.js (seam E5) via
  // window.api.workspaceTransfer. Export bundles artists, history, and
  // settings into a zip chosen by the user.
  // Import replaces the local workspace with the zip and restarts the app.
  const dataCard = section({
    id: 'set-data',
    title: 'Data',
    // UNIT 8R (item D): both help lines are LOAD-BEARING safety copy for a
    // destructive/irreversible action (import replaces the whole workspace and
    // restarts the app), so they are RELOCATED, never deleted — they already
    // sat inside their own row's left column, and are now programmatically
    // bound to the button that performs the action via aria-describedby.
    body: `
    <div class="set-row">
      <div>
        <div>Export workspace</div>
        <p class="muted sm" id="ws-export-help">Saves all artists, streaming history, and settings to a zip file — use this to move your workspace to another machine.</p>
      </div>
      <button class="btn sm" data-action="settings-export-workspace" aria-describedby="ws-export-help">Export workspace…</button>
    </div>
    <div class="set-row">
      <div>
        <div>Import workspace</div>
        <p class="muted sm" id="ws-import-help">Replaces the current workspace with a previously exported zip. The app restarts automatically. API keys must be re-entered after import.</p>
        <p class="muted sm" id="ws-import-drift">${escapeHtml(IMPORTED_SNAPSHOT_NOTE)} Until this Mac syncs, everything it shows is the moment the export was taken — not what the other Mac holds now.</p>
      </div>
      <button class="btn sm" data-action="settings-import-workspace" aria-describedby="ws-import-help ws-import-drift">Import workspace…</button>
    </div>`,
  });

  // ── Updates card (GitHub token for private-feed auto-updates) ──
  // The update token is a GitHub fine-grained PAT stored in the encrypted secret
  // store (appkeys.updateToken). The updater re-wires itself immediately after
  // save or clear. Token is NEVER stored in state — read from DOM at save time.
  const snap = ctx.updaterStatus || null;
  const snapMode = snap && snap.mode ? snap.mode : null;
  const snapModeLabel = snapMode === 'signed-auto'
    ? 'Signed build — auto-updates via notarized channel'
    : snapMode === 'private-auto-manual'
      ? 'Private feed — token-authenticated GitHub releases'
      : snapMode === 'unsigned-manual'
        ? 'Manual — no token set'
        : 'Unknown';
  // A refused token must stay visible after the toast fades: the last check's outcome, or the
  // updater's own error state, whichever is on hand.
  // The updater's own snapshot is the truth: a later good check (or an install in flight) clears
  // the note. The stored outcome only speaks while no snapshot is on hand.
  const snapState = snap && snap.state ? snap.state : null;
  const lastCheck = !snapState && ctx.updateCheckOutcome && ctx.updateCheckOutcome.ok === false ? ctx.updateCheckOutcome : null;
  const updateNote = lastCheck || (snapState === 'error' ? describeUpdateCheck({ ok: false, state: 'error', message: snap.message || '' }) : null);
  const snapVersionLine = snap && snap.currentVersion
    ? `v${escapeHtml(snap.currentVersion)}` +
      (snap.latestVersion ? ` · Latest: v${escapeHtml(snap.latestVersion)}` : '') +
      (snap.state && snap.state !== 'idle' ? ` · ${escapeHtml(snap.state)}` : '')
    : '';
  // UNIT 8R (item D): the PAT instructions are load-bearing (they name the
  // required scope AND the "stored encrypted on this machine only" security
  // fact) — relocated as control-attached help bound to the input via
  // aria-describedby inside the field's own `.ws-field` column, never deleted.
  const updatesCard = section({
    id: 'set-updates',
    title: 'Software updates',
    body: `
    <div class="ws-field">
      <label for="ws-update-token-input">Update token</label>
      <div class="row-flex gap10">
        <input id="ws-update-token-input" class="ws-rename-input" type="password"
          autocomplete="new-password" spellcheck="false" maxlength="2000"
          placeholder="Fine-grained GitHub token (Contents: Read-only)"
          aria-label="Update token" aria-describedby="ws-update-token-help" />
        <button class="btn primary sm" data-action="settings-save-update-token">Save</button>
        <button class="btn sm" data-action="settings-clear-update-token">Clear</button>
      </div>
      <p class="muted sm" id="ws-update-token-help">Paste a fine-grained GitHub token for the alecmari/fanmetrics repository with Contents set to Read-only. Stored encrypted on this Mac only. Saving also checks for updates once. Leave blank to update manually.</p>
    </div>
    ${updateNote ? `<p class="sm set-foot" role="status" data-update-check-note="${escapeHtml(updateNote.ok ? 'ok' : 'error')}">${escapeHtml(updateNote.message)}</p>` : ''}
    ${snap ? `<div class="muted sm set-foot">Mode: ${escapeHtml(snapModeLabel)}${snapVersionLine ? ` · ${snapVersionLine}` : ''}</div>` : ''}`,
  });

  return wsCard + generalCard + updatesCard + artistsCard + membersCard + dataCard;
}

// Workspace delegated actions.
export const workspaceActions = {
  // Enter inline rename mode. D-39: workspaceRenaming is an object { value }
  // that doubles as the live input buffer; seed it with the current name so the
  // prefill matches the read view.
  'workspace-rename-start': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const current = ctx.workspace && typeof ctx.workspace.name === 'string'
      ? ctx.workspace.name.trim()
      : '';
    const seed = (current && current.toLowerCase() !== 'fanmetrics') ? current : 'Workspace';
    ctx.workspaceRenaming = { value: seed };
    ctx.workspaceRenameError = null;
    if (typeof ctx._render === 'function') ctx._render();
  },

  // Cancel inline rename — return to read view.
  'workspace-rename-cancel': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    ctx.workspaceRenaming = false;
    ctx.workspaceRenameError = null;
    if (typeof ctx._render === 'function') ctx._render();
  },

  // D-39: input event — persist the typed value into state on every keystroke so
  // a render between keypress and Save (e.g. a 1s elapsed tick) can't drop the
  // uncommitted text. We deliberately do NOT re-render here: re-rendering on
  // every keystroke would reset the caret. The next external render reads the
  // tracked value via the view's `editValue`.
  'workspace-rename-input': (target, ctx, eventType) => {
    if (eventType && eventType !== 'input') return;
    if (!ctx.workspaceRenaming) return; // not in edit mode — ignore stray events
    const value = target && typeof target.value === 'string' ? target.value : '';
    // Reassign a fresh object (immutable-style mutation; the boolean edit-mode
    // check `!!ctx.workspaceRenaming` still holds for any non-empty object).
    ctx.workspaceRenaming = { value };
  },

  // Save the new name: read the tracked value from STATE (not the DOM — D-39),
  // validate, patch settings.workspaceName, then reload to surface the updated
  // workspace.name from the read model.
  'workspace-rename-save': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    // D-39: the live value is tracked in state via workspace-rename-input, so a
    // render between the last keystroke and this click can't lose it. Fall back
    // to '' if somehow not in edit mode.
    const rawValue = (ctx.workspaceRenaming && typeof ctx.workspaceRenaming === 'object'
      && typeof ctx.workspaceRenaming.value === 'string')
      ? ctx.workspaceRenaming.value
      : '';
    const trimmed = rawValue.trim();
    // Client-side guard: mirrors the backend validation (200 chars max, non-empty
    // or explicit clear). Empty string clears to the default "Workspace" fallback.
    if (trimmed.length > 200) {
      ctx.workspaceRenameError = 'Name must be 200 characters or fewer.';
      if (typeof ctx._render === 'function') ctx._render();
      return;
    }
    // '' is valid (clears the stored name → falls back to "Workspace").
    try {
      const result = await window.api.settings.patch({ workspaceName: trimmed });
      if (result && result.success === false) throw new Error(result.error || 'Could not update workspace name');
      ctx.workspaceRenaming = false;
      ctx.workspaceRenameError = null;
      showToast('success', trimmed ? `Workspace renamed to "${trimmed}".` : 'Workspace name cleared.');
      // Reload so workspace.name from the read model reflects the saved value.
      if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
      else if (typeof ctx._render === 'function') ctx._render();
    } catch (error) {
      ctx.workspaceRenameError = error.message || 'Could not save workspace name.';
      if (typeof ctx._render === 'function') ctx._render();
    }
  },

  // §8 REAL: desktop-notifications toggle. The view renders a .toggle BUTTON
  // (click), so this is a click handler reading the current value from
  // ctx.settings and flipping it — overriding the legacy app.js change-based
  // checkbox handler (the registry dispatcher consults registered handlers
  // first). Default-off (undefined → false).
  'settings-toggle-notifications': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const next = !(ctx.settings && ctx.settings.notificationsEnabled === true);
    try {
      const result = await window.api.settings.patch({ notificationsEnabled: next });
      if (result && result.success === false) throw new Error(result.error || 'Could not update');
      ctx.settings = await loadSettingsBundle();
    } catch (error) {
      showToast('error', `Could not update: ${error.message || error}`);
    }
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
    else if (typeof ctx._render === 'function') ctx._render();
  },

  // §8 REAL: auto-check-for-updates toggle. Same click pattern as above.
  'settings-toggle-check-updates': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const next = !(ctx.settings && ctx.settings.checkForUpdates === true);
    try {
      const result = await window.api.settings.patch({ checkForUpdates: next });
      if (result && result.success === false) throw new Error(result.error || 'Could not update');
      ctx.settings = await loadSettingsBundle();
    } catch (error) {
      showToast('error', `Could not update: ${error.message || error}`);
    }
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
    else if (typeof ctx._render === 'function') ctx._render();
  },

  // Save the update token — reads from the DOM input (never state, bearer secret).
  // Calls the IPC handler which validates, stores in encrypted secret store, and
  // immediately re-wires the auto-updater so the change takes effect at once.
  'settings-save-update-token': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const doc = typeof document !== 'undefined' ? document : null;
    const el = doc ? doc.getElementById('ws-update-token-input') : null;
    const raw = el && typeof el.value === 'string' ? el.value : '';
    const token = raw.trim();
    if (!token) {
      showToast('error', 'Enter a token before saving.');
      if (typeof ctx._render === 'function') ctx._render();
      return;
    }
    if (!window.api || !window.api.app || typeof window.api.app.saveUpdateToken !== 'function') {
      showToast('error', 'Update token API is not available in this build.');
      if (typeof ctx._render === 'function') ctx._render();
      return;
    }
    try {
      const res = await window.api.app.saveUpdateToken(token);
      if (res && res.success === false) throw new Error(res.error || 'Could not save token.');
      if (el) el.value = ''; // clear the field — never leave a PAT in the DOM
      // Saving proves nothing about the token: check the feed once and say what
      // really happened (a refused token must not read as success).
      let outcome = null;
      if (typeof window.api.app.checkUpdate === 'function') {
        outcome = describeUpdateCheck(await window.api.app.checkUpdate().catch(() => null));
      }
      ctx.updateCheckOutcome = outcome;
      if (!outcome) showToast('success', 'Update token saved. The updater will use it immediately.');
      else if (outcome.ok) showToast('success', 'Update token saved. Checked for updates.');
      else showToast(outcome.tone === 'info' ? 'info' : 'error', `Update token saved, but: ${outcome.message}`);
      // Reload the updater status snapshot so the mode line reflects the change.
      if (typeof window.api.app.updaterStatus === 'function') {
        ctx.updaterStatus = await window.api.app.updaterStatus().catch(() => null);
      }
    } catch (err) {
      showToast('error', err.message || 'Could not save the update token.');
    }
    if (typeof ctx._render === 'function') ctx._render();
  },

  // Clear the stored update token from the encrypted secret store.
  'settings-clear-update-token': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (!window.api || !window.api.app || typeof window.api.app.clearUpdateToken !== 'function') {
      showToast('error', 'Update token API is not available in this build.');
      if (typeof ctx._render === 'function') ctx._render();
      return;
    }
    try {
      const res = await window.api.app.clearUpdateToken();
      if (res && res.success === false) throw new Error(res.error || 'Could not clear token.');
      ctx.updateCheckOutcome = null;
      showToast('success', 'Update token cleared. The app will update manually going forward.');
      if (typeof window.api.app.updaterStatus === 'function') {
        ctx.updaterStatus = await window.api.app.updaterStatus().catch(() => null);
      }
    } catch (err) {
      showToast('error', err.message || 'Could not clear the update token.');
    }
    if (typeof ctx._render === 'function') ctx._render();
  },

  // Time zone picker: change event from the <select>. Value is a valid IANA id
  // (or "" to clear back to host local time). Patches settings.workspaceTimezone.
  'workspace-set-timezone': async (target, ctx, eventType) => {
    if (eventType !== 'change') return;
    const tz = target.value || '';
    // Validate client-side: if non-empty, must be a zone Intl accepts.
    if (tz) {
      try {
        Intl.DateTimeFormat(undefined, { timeZone: tz });
      } catch (_) {
        showToast('error', `"${tz}" is not a valid time zone.`);
        if (typeof ctx._render === 'function') ctx._render();
        return;
      }
    }
    try {
      const result = await window.api.settings.patch({ workspaceTimezone: tz });
      if (result && result.success === false) throw new Error(result.error || 'Could not update time zone');
      showToast('success', tz ? `Time zone set to ${tz}.` : 'Time zone cleared — using host local time.');
      // Reload so workspace.timezone from the read model reflects the saved value.
      if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
      else if (typeof ctx._render === 'function') ctx._render();
    } catch (error) {
      showToast('error', `Could not save time zone: ${error.message || error}`);
      if (typeof ctx._render === 'function') ctx._render();
    }
  },
};
