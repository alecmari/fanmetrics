// screens/settings/sections/workspace.js — U-71 · SETTINGS §2, WORKSPACE.
//
// CONTRACT (read-only, owner checkout):
//   /Users/jdoe/Desktop/Fanmetrics Alpha/SETTINGS-REFINED.html
//     secWorkspace()  :527-556 — TWO panels: `Workspace` (3 rows) and
//                                `Artists` (roster + "＋ Add artist")
//     head(...)       :548-552 — verbatim copy
//
// ── DATA SOURCES (every displayed value, named) ────────────────────────────
//   workspace name        window.api.v2.workspace.load() → `name`
//   time zone             window.api.v2.workspace.load() → `timezone`
//   Mode                  NOTHING. See below.
//   artists roster        window.api.v2.workspace.load() → `artists[]`
//   accounts per artist   the same payload's `artist.platformCount`
//   releases per artist   window.api.v2.discography.load(artistId) → `releases`
//
// ── THE `Mode` ROW IS THE POINT OF THIS SECTION ────────────────────────────
// The artifact draws `Mode` with a stored value (`artist`) and no control.
//
// THE ORIGINAL PORT RENDERED NEITHER, on the reading that nothing in this tree
// stored an app mode and no ruling assigned one — so the row showed `◆ decision
// pending`. THE FIRST HALF OF THAT READING WAS WRONG (audit F-03): the mode is
// stored, has been all along, and is already wired end to end. `profile.js`
// keeps it on this Mac, decides which screen the app opens on, and decides
// whether the roster and its cross-artist views appear in navigation at all.
// The only missing piece was a way to CHOOSE it: the value could be changed
// exclusively by hand-editing this Mac's stored preferences, which is why the
// roster's own locked state had no action to offer.
//
// So this row is now a real control, and it is the ONLY writer of that value on
// this surface. It offers exactly the two modes the profile system publishes as
// choosable — a third mode exists for the life of a campaign and is transient
// by construction, so it is never offered here and can never be written from
// here. The write goes through the profile system's own save path, which is the
// single chokepoint that refuses to put a campaign's temporary mode on disk.

import { escapeHtml } from '../../../lib.js';
import { pr } from '../../../adapters/_shared/format.js';
import { registerRouteActions } from '../../../core/events.js';
import { loadWorkspaceVM } from '../../../adapters/workspace-adapter.js';
import { ownerDataOnly } from '../../../state/collect-role.js';
import { noCaptureYetState } from '../../../components/absence.js';
// D3 doorway fix (2026-08-28): IMPORTED_SNAPSHOT_NOTE is the SAME constant the
// legacy `screens/settings/workspace.js` import row and the Sync section's
// "Received evidence" panel already print — imported here, never retyped, so
// this surface's copy of the honesty line can never drift from theirs.
import { IMPORTED_SNAPSHOT_NOTE } from '../../../adapters/observations-adapter.js';
import {
  MODE_DEFS, loadProfile, applyProfile,
} from '../../../profile.js';
import {
  row, panel, btn, txtf, sel, seg, disc, SCOPE_MAC, SCOPE_TEAM,
} from '../row.js';

/** The closed set of choosable mode ids — the picker's list, and the guard's. */
const CHOOSABLE_MODE_IDS = Object.freeze(MODE_DEFS.map((m) => m.id));

/** Whether `id` is one this surface is allowed to offer or to write. */
function isChoosableMode(id) {
  return typeof id === 'string' && CHOOSABLE_MODE_IDS.includes(id);
}

/**
 * The IANA zone list for the picker.
 *
 * `Intl.supportedValuesOf` (Chromium ≥ 99) is the real source; the curated
 * fallback below is a list of REAL zone ids, not sample data — it exists so the
 * control is populated on a runtime that cannot enumerate. A sibling copy lives
 * in this screen's live five-section body (`screens/settings/workspace.js`,
 * module-private there); the two are consolidated when that body retires, and
 * neither is on the other's writable file list tonight.
 */
const FALLBACK_ZONES = Object.freeze([
  'Africa/Cairo', 'Africa/Johannesburg', 'Africa/Lagos', 'Africa/Nairobi',
  'America/Anchorage', 'America/Bogota', 'America/Chicago', 'America/Denver',
  'America/Lima', 'America/Los_Angeles', 'America/Mexico_City',
  'America/New_York', 'America/Phoenix', 'America/Sao_Paulo',
  'America/Toronto', 'America/Vancouver',
  'Asia/Bangkok', 'Asia/Dubai', 'Asia/Hong_Kong', 'Asia/Jakarta',
  'Asia/Kolkata', 'Asia/Manila', 'Asia/Seoul', 'Asia/Shanghai',
  'Asia/Singapore', 'Asia/Tokyo',
  'Australia/Brisbane', 'Australia/Melbourne', 'Australia/Perth', 'Australia/Sydney',
  'Europe/Amsterdam', 'Europe/Athens', 'Europe/Berlin', 'Europe/Brussels',
  'Europe/Dublin', 'Europe/Helsinki', 'Europe/Istanbul', 'Europe/Lisbon',
  'Europe/London', 'Europe/Madrid', 'Europe/Oslo', 'Europe/Paris',
  'Europe/Prague', 'Europe/Rome', 'Europe/Sofia', 'Europe/Stockholm',
  'Europe/Warsaw', 'Europe/Zurich',
  'Pacific/Auckland', 'Pacific/Honolulu', 'UTC',
]);

function zoneList() {
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.supportedValuesOf === 'function') {
      const zones = Intl.supportedValuesOf('timeZone');
      if (Array.isArray(zones) && zones.length) return zones;
    }
  } catch (_e) { /* fall through to the curated list */ }
  return FALLBACK_ZONES;
}

/** The host's own resolved zone, or `null` if the platform will not say. */
function hostZone() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz || null;
  } catch (_e) {
    return null;
  }
}

/**
 * The stored workspace name, or `null`.
 *
 * `Workspace` is the FALLBACK LABEL, never a stored value, and the fallback is
 * deliberately never the product name — an unnamed workspace must not be
 * mistakable for a branded one. A stored name that happens to read like the
 * product name is still a stored name and is returned as-is; this only refuses
 * to INVENT one.
 */
function storedName(workspace) {
  const n = (workspace && typeof workspace.name === 'string') ? workspace.name.trim() : '';
  return n === '' ? null : n;
}

function storedZone(workspace) {
  const z = (workspace && typeof workspace.timezone === 'string') ? workspace.timezone.trim() : '';
  return z === '' ? null : z;
}

/* ── PANEL 1 · WORKSPACE ──────────────────────────────────────────────────── */

/**
 * The `Mode` row (F-03).
 *
 * `profile` is the ONE shared profile object every other surface reads, threaded
 * in rather than re-read here, so this row can never disagree with the screen it
 * is describing.
 *
 * `canChoose` is a DISPLAY gate and is described as one. It follows the same
 * posture the rest of this app already takes toward an unread workspace record —
 * an unknown role is not treated as a refusal, because a role that has not
 * loaded yet is not a role that said no. Nothing on this surface is a security
 * boundary; hiding a view protects nobody's data, and the help copy says so
 * rather than implying an enforcement that does not exist.
 */
function modeRow(profile, canChoose, role) {
  const current = (profile && typeof profile.modeId === 'string') ? profile.modeId : null;
  const chosen = isChoosableMode(current) ? current : null;

  // A campaign is running: the mode in memory is that campaign's, it reverts on
  // its own when the campaign ends, and it is not one of the two on offer. The
  // row says that instead of showing neither button pressed with no explanation.
  if (current && !chosen) {
    return row({
      id: 'ws-mode',
      state: 'na',
      label: 'Mode',
      help: 'A campaign is running, and it sets the app’s perspective for as long as it lasts. '
        + 'Your own choice comes back by itself when the campaign ends.',
      helpTip: 'A campaign’s perspective is deliberately temporary and is never written to this '
        + 'Mac, so ending the campaign restores exactly what you had chosen before it started.',
    });
  }

  const options = MODE_DEFS.map((m) => ({ value: m.id, label: m.name }));
  const descriptions = MODE_DEFS.map((m) => `${m.name} — ${m.desc}`).join(' ');

  if (!canChoose) {
    return row({
      id: 'ws-mode',
      state: chosen ? 'on' : 'unset',
      label: 'Mode',
      // Read-only: the value is still shown, because hiding what the app is
      // currently doing would be less honest than showing it uneditable.
      val: chosen ? (MODE_DEFS.find((m) => m.id === chosen) || {}).name : null,
      help: `${descriptions} Manager opens the workspace-wide roster, so this workspace lists it `
        + `as an administrator’s choice${role ? ` and your role here is ${role}` : ''}.`,
      helpTip: 'This is a display gate on this Mac: it decides which screens are offered, not what '
        + 'may be read. Nothing captured is hidden or revealed by it.',
    });
  }

  return row({
    id: 'ws-mode',
    state: chosen ? 'on' : 'unset',
    label: 'Mode',
    ctl: seg({
      action: 'workspace-set-mode',
      options,
      current: chosen || '',
      ariaLabel: 'Mode',
    }),
    help: `${descriptions} Stored on this Mac only — it changes which screen the app opens on and `
      + 'which views are offered, never what has been captured.',
    helpTip: 'Switching takes effect on the next screen you open; the screen you land on first '
      + 'after a restart follows this choice too.',
    prov: 'kept with this Mac’s own display preferences · never synced to the workspace',
  });
}

function identityPanel(workspace, profile, canChoose, role) {
  const name = storedName(workspace);
  const tz = storedZone(workspace);
  const host = hostZone();

  const nameRow = row({
    id: 'ws-name',
    state: name ? 'on' : 'unset',
    label: 'Workspace name',
    ctl: txtf({
      action: 'sn-ws-name',
      value: name || '',
      placeholder: 'Workspace',
      ariaLabel: 'Workspace name',
    }),
    help: name
      ? 'Stored on the workspace record.'
      : 'No name stored — “Workspace” is the fallback. The fallback is deliberately never the '
        + 'product name, so an unnamed workspace can’t be mistaken for a branded one.',
  });

  const zoneOptions = [{ value: '', label: host ? `Host local time · ${host}` : 'Host local time' }]
    .concat(zoneList().map((z) => ({ value: z, label: z })));

  const tzRow = row({
    id: 'ws-timezone',
    state: tz ? 'on' : 'unset',
    label: 'Time zone',
    ctl: sel({
      action: 'workspace-set-timezone',
      options: zoneOptions,
      current: tz || '',
      ariaLabel: 'Time zone',
      // 2026-09-24 optimize-16 (item 63): the zone list is ~400 long, so the
      // app dropdown gets its type-to-filter box.
      searchable: true,
    }),
    help: tz
      ? 'Display only. Every stamp and recorded date is UTC either way.'
      : 'Following this Mac. Display only. Every stamp and recorded date is UTC either way.',
  });

  return panel({
    id: 'ws-identity',
    title: 'Workspace',
    sub: 'What is this workspace called, and which time zone does it read in?',
    scope: `${SCOPE_TEAM}. Mode is saved on this Mac only.`,
    body: nameRow + tzRow + modeRow(profile, canChoose, role),
  });
}

/** Artists page: the workspace identity panel. */
export function renderWorkspaceIdentityPanel(vm, ctx) {
  const c = ctx || {};
  const workspace = c.workspace || (vm && vm.workspace) || null;
  const role = (workspace && typeof workspace.role === 'string' && workspace.role)
    ? workspace.role
    : null;
  return identityPanel(workspace, c.profile || null, role === null || role === 'admin', role);
}

/* ── PANEL 1.5 · WORKSPACE TRANSFER (D3 HIGH DEFECT FIX) ─────────────────────
 *
 * The export/import doors were unreachable in the live UI: the only markup
 * that carried `data-action="settings-export-workspace"` /
 * `"settings-import-workspace"` and the `#ws-import-drift` honesty banner
 * lived in the LEGACY `screens/settings/workspace.js` body, behind a dead
 * SECTIONS map nothing renders (`stateInit.settingsView` is `'rail'`;
 * `resolveSection` is never called). This chassis — the live one, registered
 * at the bottom of this file — had no export/import controls at all.
 *
 * The two `data-action` handlers themselves were never missing: they are
 * `settingsActions['settings-export-workspace' | 'settings-import-workspace']`
 * in `screens/settings/handlers.js`, registered GLOBALLY via
 * `registerActions(actions)` in `screens/settings/index.js:153` — a flat,
 * non-route-scoped registration. So this panel only needed to draw the door;
 * the handler behind it was already live and orphaned, not missing.
 *
 * The legacy body + its dead SECTIONS map are left as-is (out of scope for
 * this fix); this comment is the marker that the door moved here.
 */

/**
 * Descriptions kept as named constants (not inlined at both the visible
 * `help:` copy and the `aria-describedby` target) so the two can never read
 * two different things for the same button — same discipline as
 * `IMPORTED_SNAPSHOT_NOTE` itself.
 *
 * The size line states a real measured export (83.6MB) alongside the
 * observed range, rather than a single number that would read as a promise
 * this build cannot make for every workspace.
 */
const EXPORT_HELP = 'Exports settings without secrets, plus the full local database, to a zip '
  + 'file — typically 80–400MB (a recent export on this Mac measured 83.6MB). Use it to move this '
  + 'workspace to another machine.';

const IMPORT_HELP = 'Replaces the current workspace with a previously exported zip. The app '
  + 'restarts automatically. API keys must be re-entered after import.';

/**
 * `row()`'s `help:` slot renders the visible description (column 2, prose
 * width) but has no way to give that element an `id` — `panel()`/`row()`
 * are not touched by this fix, so the button's `aria-describedby` target is
 * instead a `.sr-only` duplicate co-located with the button in `valHtml`.
 * The SIGHTED reading is the row's own `help:` line; the SCREEN-READER
 * reading, reached via `aria-describedby`, is this same sentence — never a
 * second, differently-worded copy.
 */
/**
 * Data & backups: the workspace transfer and artist-setup rows.
 * fix16 w-ui (roles-welcome-r1-7): a reader keeps both exports; the two
 * imports write the owner's artists and data, so they are removed for a
 * reader or a manager who is an edition reader (ownerDataOnly — main
 * refuses them as well).
 */
export function transferRows(ctx) {
  const exportBtn = '<span class="sr-only" id="ws-export-help">' + escapeHtml(EXPORT_HELP) + '</span>'
    + '<button class="sn-btn" type="button" data-action="settings-export-workspace"'
    + ' aria-describedby="ws-export-help">Export workspace…</button>';

  const exportRow = row({
    id: 'ws-export',
    state: 'na',
    label: 'Export workspace',
    valHtml: exportBtn,
    help: EXPORT_HELP,
  });

  // The D3 banner: same wording as the legacy import row and the Sync
  // section's "Received evidence" panel, shown here VISIBLY (via `help:`,
  // appended to the row's own description) and reachable by screen reader
  // via `aria-describedby="ws-import-help ws-import-drift"`, matching the
  // legacy markup's two-id pattern.
  const driftText = `${IMPORTED_SNAPSHOT_NOTE} Until this Mac syncs, everything it shows is the `
    + 'moment the export was taken — not what the other Mac holds now.';

  const importBtn = '<span class="sr-only" id="ws-import-help">' + escapeHtml(IMPORT_HELP) + '</span>'
    + '<span class="sr-only" id="ws-import-drift">' + escapeHtml(driftText) + '</span>'
    + '<button class="sn-btn" type="button" data-action="settings-import-workspace"'
    + ' aria-describedby="ws-import-help ws-import-drift">Import workspace…</button>';

  const importRow = row({
    id: 'ws-import',
    state: 'na',
    label: 'Import workspace',
    valHtml: importBtn,
    help: `${IMPORT_HELP} ${driftText}`,
  });

  // 2026-09-24 optimize-16 (item 64): the artist-setup profile doors. Both
  // handlers (`settings-export-setup` / `settings-import-setup`,
  // screens/settings/handlers.js — globally registered, backed by
  // window.api.setup.exportProfile/importProfile) were complete and had no
  // emitter. Lighter than a workspace zip: artists, accounts, a few settings.
  const setupRow = row({
    id: 'ws-setup-profile',
    state: 'na',
    label: 'Artist setup',
    valHtml: '<span class="sn-ctlpair">'
      + btn({ action: 'settings-export-setup', label: 'Export setup…', tone: 'ghost' })
      + ownerDataOnly(ctx, btn({ action: 'settings-import-setup', label: 'Import setup…', tone: 'ghost' }))
      + '</span>',
    help: 'A small JSON file with the artist list, their account handles and a few preferences '
      + '(schedule, theme, notifications) — no captured data.'
      + ownerDataOnly(ctx, ' Importing adds artists and skips names that already exist.'),
  });

  // ownerDataOnly covers a membership reader AND a manager who is an edition
  // reader: main refuses WORKSPACE_TRANSFER.IMPORT on both.
  return exportRow + ownerDataOnly(ctx, importRow) + setupRow;
}

/* ── PANEL 1.6 · SOFTWARE UPDATES (D4 doorway fix, same shape as D3 above) ──
 *
 * The token input, the Save/Clear buttons and the status footer are the
 * LEGACY body's own markup (`screens/settings/workspace.js`'s `updatesCard`),
 * copied here rather than re-derived — the two actions it targets,
 * `settings-save-update-token` / `settings-clear-update-token`, are that same
 * file's `workspaceActions`, already spread into the globally-registered
 * action map (handlers.js:690) and untouched by this fix. Only the DOOR and
 * the status fetch (loadWorkspaceSection above) were missing.
 */
const UPDATE_MODE_LABELS = Object.freeze({
  'signed-auto': 'Signed build — auto-updates via notarized channel',
  'private-auto-manual': 'Private feed — token-authenticated GitHub releases',
  'unsigned-manual': 'Manual — no token set',
});

/** General › Updates: token, check / install. `leadRows` go first. */
export function updatesPanel(ctx, leadRows) {
  const snap = (ctx && ctx.updaterStatus) || null;
  const modeLabel = snap && snap.mode && UPDATE_MODE_LABELS[snap.mode]
    ? UPDATE_MODE_LABELS[snap.mode]
    : 'Unknown';
  const tokenBtn = '<span class="sr-only" id="ws-update-token-help">'
    + 'Paste a fine-grained GitHub token for the alecmari/fanmetrics repository with Contents set to Read-only. '
    + 'Stored encrypted on this Mac only. Leave blank to update manually.</span>'
    + '<div class="row-flex gap10">'
    + '<input id="ws-update-token-input" class="ws-rename-input" type="password"'
    + ' autocomplete="new-password" spellcheck="false" maxlength="2000"'
    + ' placeholder="Fine-grained GitHub token (Contents: Read-only)"'
    + ' aria-label="Update token" aria-describedby="ws-update-token-help" />'
    + '<button class="sn-btn" type="button" data-action="settings-save-update-token">Save</button>'
    + '<button class="sn-btn" type="button" data-action="settings-clear-update-token">Clear</button>'
    + '</div>';

  const tokenRow = row({
    id: 'ws-update-token',
    state: 'na',
    label: 'Update token',
    valHtml: tokenBtn,
    help: 'Paste a fine-grained GitHub token for the alecmari/fanmetrics repository with Contents set to Read-only. '
      + 'Stored encrypted on this Mac only. Leave blank to update manually.',
  });

  // 154-2 — the downloaded→restart affordance. `snap.state === 'downloaded'`
  // is the one shape both the polled snapshot (electron/main.js's
  // updaterStatus()) and the live push (boot/subscriptions.js's onStatus
  // normalizer) agree on, so this is the single condition that decides
  // whether the app has something installable sitting on disk right now.
  // `btn()` (row.js) already escapes every attribute via `pr()`/`escapeHtml`,
  // so the pending version is safe to interpolate into the label.
  const downloaded = !!(snap && snap.state === 'downloaded');
  const pendingVersion = snap && snap.latestVersion ? String(snap.latestVersion) : '';
  const restartLabel = pendingVersion
    ? `Restart to update to v${pendingVersion}`
    : 'Restart to update';

  const actionRow = downloaded
    ? row({
      id: 'ws-update-install',
      state: 'on',
      label: 'Update ready',
      valHtml: btn({ action: 'settings-install-update', label: restartLabel }),
      help: pendingVersion
        ? `v${pendingVersion} has finished downloading. Restart to finish installing it.`
        : 'An update has finished downloading. Restart to finish installing it.',
    })
    : row({
      id: 'ws-update-check',
      state: 'na',
      label: 'Check for updates',
      valHtml: btn({ action: 'settings-check-update', label: 'Check for updates', tone: 'ghost' }),
      help: 'Look for a newer build now instead of waiting for the next automatic check.',
    });

  return panel({
    id: 'ws-updates',
    title: 'Updates',
    sub: 'Is this Mac on the latest version?',
    scope: SCOPE_MAC,
    body: (leadRows || '') + actionRow
      + disc('ws-update-token', 'Private update feed', tokenRow,
        !!(ctx && ctx.settingsDisc && ctx.settingsDisc['ws-update-token'])),
    foot: snap
      // The installed version is omitted when a lead row above already states it.
      ? `Update channel: ${modeLabel}.${!leadRows && snap.currentVersion ? ` Installed: v${snap.currentVersion}.` : ''}${snap.latestVersion ? ` Latest available: v${snap.latestVersion}.` : ''}`
      : 'Update channel: not read yet.',
  });
}

/* ── PANEL 2 · ARTISTS ────────────────────────────────────────────────────── */

/**
 * One artist row.
 *
 * The counts are TWO SEPARATE FACTS from two payloads, and either can be
 * missing on its own. A missing release count does not suppress a known account
 * count and it never prints as `0` — `0 releases` and "we did not read the
 * discography" are different claims, and only the first is a number.
 */
function artistRow(artist, releaseCount) {
  const parts = [];
  if (Number.isFinite(releaseCount)) {
    parts.push(`${releaseCount} ${releaseCount === 1 ? 'release' : 'releases'}`);
  }
  const accounts = Number.isFinite(artist.platformCount) ? artist.platformCount : null;
  if (accounts != null) {
    parts.push(`${accounts} ${accounts === 1 ? 'account' : 'accounts'}`);
  }

  const counts = parts.length
    ? `<span class="sn-acount">${pr(parts.join(' · '))}</span>`
    : '<span class="sn-acount sn-dim">counts not read</span>';

  const edit = `<button class="sn-btn sn-ghost" type="button" data-action="open-edit-artist"`
    + ` data-artist-id="${escapeHtml(String(artist.id == null ? '' : artist.id))}"`
    + ` aria-label="Edit ${escapeHtml(artist.name || 'artist')}">Edit…</button>`;

  return row({
    id: `ws-artist-${artist.id}`,
    state: 'on',
    label: artist.name || 'Untitled artist',
    valHtml: `${counts}${edit}`,
    // 1.6: one plain row per artist; the count cell already says when a
    // count was not read, so the row carries no repeated paragraph.
  });
}

/** Artists page: the artist list. */
export function artistsPanel(workspace, releasesById, leadRows) {
  const lead = leadRows || '';
  const artists = (workspace && Array.isArray(workspace.artists)) ? workspace.artists : [];

  const addBtn = '<div class="sn-addrow">'
    + btn({ action: 'open-add-artist', label: '＋ Add artist' })
    + '</div>';

  if (artists.length === 0) {
    return panel({
      id: 'ws-artists',
      title: 'Artists',
      sub: 'Which artists does this workspace follow?',
      scope: SCOPE_TEAM,
      body: lead + noCaptureYetState({
        statement: 'No artists in this workspace yet.',
        explanation: 'An artist is the container every account, post and release hangs from. '
          + 'Adding one is the first thing this workspace needs.',
        stampIso: null,
      }) + addBtn,
      src: 'Artists come from this workspace’s own record.',
    });
  }

  const rows = artists
    .map((a) => artistRow(a, releasesById ? releasesById[a.id] : undefined))
    .join('');

  return panel({
    id: 'ws-artists',
    title: 'Artists',
    sub: 'Which artists does this workspace follow?',
    scope: SCOPE_TEAM,
    kick: `${artists.length} in this workspace`,
    body: lead + rows + addBtn,
  });
}

/* ── THE SECTION ──────────────────────────────────────────────────────────── */

/**
 * Historical name (the workspace suites address it here): every panel the old
 * Workspace page drew, in their new homes' shapes. 1.6 (2026-09-25
 * optimize-16 w1a): the Workspace page (old id `workspace`, an alias of
 * `artists` now) is retired as a page — identity and the artist list are on
 * Artists, transfer on Data & backups, updates on General.
 */
export function renderWorkspaceSection(vm, ctx) {
  const c = ctx || {};
  const workspace = c.workspace || (vm && vm.workspace) || null;
  const releasesById = (vm && vm.artistReleases && typeof vm.artistReleases === 'object')
    ? vm.artistReleases
    : null;
  return renderWorkspaceIdentityPanel(vm, c)
    + panel({ id: 'ws-transfer', title: 'Workspace transfer', body: transferRows(c) })
    + updatesPanel(c)
    + artistsPanel(workspace, releasesById);
}

/**
 * badge(vm, ctx) — NONE, since F-03.
 *
 * This section used to report `◆ 1` for the Mode row's unruled decision. That
 * decision is ruled and the row is a working control, so the mark would now be
 * a claim about the build that is no longer true — and a rail badge nobody can
 * act on is exactly the fabricated state the badge rules exist to prevent. The
 * function is kept (rather than the registration losing its `badge` key) so
 * that "this section deliberately reports nothing" is written down somewhere a
 * reader will find it.
 */
export function workspaceBadge() {
  return null;
}

/**
 * load(state) — the data door.
 *
 * TWO fetches, and the second is per-artist. The release count is only in the
 * discography read model, which is keyed by artist, so N artists cost N reads —
 * done in parallel and each tolerated individually: an artist whose discography
 * read fails keeps its account count and shows no release count, rather than
 * taking the whole roster down.
 *
 * The per-artist counts ride on the CHASSIS VM (`state.settingsChassis`) rather
 * than a new top-level state key, because the chassis VM is handed to sections
 * as an argument and needs no `ctxKeys` declaration in a file this unit does
 * not own.
 */
export async function loadWorkspaceSection(state) {
  const workspace = await loadWorkspaceVM().catch(() => null);
  if (workspace) state.workspace = workspace;

  // D4 (docs refresh) — THE SOFTWARE-UPDATES DOOR WAS ALSO ORPHANED, same
  // shape as the D3 export/import fix `transferPanel()` above already
  // recorded: `updatesPanel()` below draws real markup for the already-live
  // `settings-save-update-token` / `settings-clear-update-token` actions
  // (screens/settings/workspace.js's `workspaceActions`, spread into the
  // globally-registered action map at handlers.js:690) — the LEGACY body's
  // own `load()` fetched this status snapshot (handlers.js:866-867), but that
  // branch is dead code under the rail seam (`state.settingsView === 'rail'`
  // returns before ever reaching it), so `ctx.updaterStatus` stayed
  // permanently null and the door had nothing to draw even once markup
  // existed. Fetched here, the same way the legacy body did.
  if (typeof window !== 'undefined' && window.api && window.api.app
    && typeof window.api.app.updaterStatus === 'function') {
    state.updaterStatus = await window.api.app.updaterStatus().catch(() => null);
  }

  const artists = (workspace && Array.isArray(workspace.artists)) ? workspace.artists : [];
  const api = (typeof window !== 'undefined' && window.api) ? window.api : null;
  const canRead = !!(api && api.v2 && api.v2.discography
    && typeof api.v2.discography.load === 'function');

  const artistReleases = {};
  if (canRead && artists.length) {
    const results = await Promise.all(artists.map(async (a) => {
      try {
        const raw = await api.v2.discography.load(a.id);
        const releases = raw && Array.isArray(raw.releases) ? raw.releases : null;
        return [a.id, releases ? releases.length : null];
      } catch (_e) {
        return [a.id, null];
      }
    }));
    for (const [id, count] of results) {
      if (Number.isFinite(count)) artistReleases[id] = count;
    }
  }

  state.settingsChassis = { ...(state.settingsChassis || {}), artistReleases };
}

/**
 * The workspace-name field, commit-on-`change`.
 *
 * Same reasoning as §1's name field: the artifact draws the field itself, not
 * an edit mode, and `input` must not re-render or the caret is destroyed. The
 * TIME ZONE control reuses the EXISTING global `workspace-set-timezone` handler
 * unmodified — `sel()` routes through the same dropdown engine that handler
 * already reads `target.value` from.
 *
 * An empty string is a VALID write: it clears the stored name back to the
 * `Workspace` fallback, exactly as the live body's rename does.
 */
export const workspaceSectionActions = {
  'sn-ws-name': async (target, ctx, eventType) => {
    if (eventType !== 'change') return;
    const raw = (target && typeof target.value === 'string') ? target.value : '';
    const trimmed = raw.trim();
    const current = (ctx.workspace && typeof ctx.workspace.name === 'string')
      ? ctx.workspace.name.trim() : '';
    if (trimmed === current) return;
    if (trimmed.length > 200) {
      ctx.workspaceRenameError = 'Name must be 200 characters or fewer.';
      if (typeof ctx._render === 'function') ctx._render();
      return;
    }
    const api = (typeof window !== 'undefined' && window.api) ? window.api : null;
    if (!api || !api.settings || typeof api.settings.patch !== 'function') {
      ctx.workspaceRenameError = 'The settings channel is not available in this build.';
      if (typeof ctx._render === 'function') ctx._render();
      return;
    }
    try {
      const res = await api.settings.patch({ workspaceName: trimmed });
      if (res && res.success === false) throw new Error(res.error || 'Could not update workspace name');
      ctx.workspaceRenameError = null;
      if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
      else if (typeof ctx._render === 'function') ctx._render();
    } catch (err) {
      ctx.workspaceRenameError = (err && err.message) || 'Could not save the workspace name.';
      if (typeof ctx._render === 'function') ctx._render();
    }
  },

  /**
   * F-03 · the Mode control.
   *
   * FOUR properties, and each one is load-bearing:
   *
   *   1. THE PICKER'S LIST IS ALSO THE GUARD'S. An id that is not one of the
   *      profile system's published choosable modes is refused outright — the
   *      handler returns having changed nothing, so a crafted `data-value` (a
   *      campaign's transient mode, a typo, an id from a future build) cannot
   *      steer the app from this surface.
   *   2. THE WRITE GOES THROUGH THE PROFILE SYSTEM'S OWN SAVE PATH, never
   *      straight to this Mac's stored preferences. That path is the single
   *      chokepoint that refuses to persist a campaign's temporary mode, and
   *      reaching around it would re-open the defect that once pinned the app's
   *      opening screen for good.
   *   3. IT READS THE STORED VALUE, not the in-memory one, as the base for the
   *      new profile — so a campaign running right now cannot have its
   *      temporary mode laundered onto disk by a click on this row.
   *   4. IT REPUBLISHES THE PROFILE onto the shared state object rather than
   *      mutating it in place, so every surface that composes navigation from
   *      the profile recomposes on the next paint (renderer rule 3).
   */
  'workspace-set-mode': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const id = (target && target.dataset) ? target.dataset.value : '';
    if (!isChoosableMode(id)) return;

    const stored = loadProfile();
    if (stored.modeId === id) return;

    // applyProfile() sets this Mac's display attributes AND saves, in that one
    // call — there is no second write here and no direct storage access.
    applyProfile({ ...stored, modeId: id });
    ctx.profile = { ...loadProfile() };

    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
    else if (typeof ctx._render === 'function') ctx._render();
  },
};

registerRouteActions('settings', workspaceSectionActions);
