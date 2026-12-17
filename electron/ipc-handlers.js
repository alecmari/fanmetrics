const { ipcMain, BrowserWindow, shell, app, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const log = require('electron-log');
const store = require('./store');
const { createSecretStore } = require('./store/secret-store');
const { pathIsUnder } = require('./shared/fs-guards');
const runtimeIdentity = require('./runtime-identity');
const { registerConnectionsHandlers } = require('./connections/ipc-handlers');
// 1.7 UI (UI-17-BUILD-PLAN §1, unit U0b): per-domain handler modules, so the
// calendar/files/history/digest units never edit this file.
const { registerCalendarHandlers, writeChannels: _calendarWriteChannels } = require('./ipc/calendar-handlers');
const { registerFilesHandlers, writeChannels: _filesWriteChannels } = require('./ipc/files-handlers');
const { registerHistoryHandlers, writeChannels: _historyWriteChannels } = require('./ipc/history-handlers');
const { registerTeamCaptureHandlers } = require('./ipc/team-capture-handlers');
const { registerDigestHandlers } = require('./ipc/digest-handlers');
// Release 18 sync safety net (wave 0): reserved channels, E_NOT_READY stubs.
const { registerSyncDebugHandlers } = require('./ipc/sync-debug-handlers');
const { registerSyncHealthHandlers } = require('./ipc/sync-health-handlers');
const { registerSyncRestoreHandlers } = require('./ipc/sync-restore-handlers');
const { registerSyncFlagsHandlers } = require('./ipc/sync-flags-handlers');
const { createTeamController } = require('./team/controller');
const { registerTeamHandlers, _requireAdminOrForbidden } = require('./team/ipc-handlers');
const { createAmbientSync } = require('./team/ambient-sync');
// PERF-152 (2): ./scraper-runner is NOT required here.
//
// Requiring it at top of file pulled the entire collection graph —
// scraper-runner → usage-tracker → apify-client, plus the Playwright browser
// modules — into EVERY boot, including a viewer boot that will never collect
// anything (see electron/collection-switch.js: collection is hard-disabled and
// only a test/dev env override turns it back on). Parsing and evaluating that
// graph is pure startup cost paid by every launch for a code path most launches
// never touch.
//
// Each of the four call sites below requires it lazily instead. Node caches
// modules, so the first handler invocation pays the load exactly once and every
// later call is a cache hit — behaviour when the handlers ARE invoked is
// unchanged. The former top-level `usageTracker` binding is gone outright: it
// had no call site in this file (scraper-runner owns the usage logging).
//
// U2 (internal-alpha campaign §4-U2) — thin coalescing wrapper for the
// after-scrape sync cadence. Dependency-free; see that file's header.
const { makeCoalescedTrigger } = require('./sync-cadence');
const { v4: uuidv4 } = require('uuid');
const { classifyError, resolveError } = require('./shared/error-codes');
const {
  validateSender,
  setRendererUrl,
  validateAccountId,
  validatePlatform,
  validateAccountPayload,
  validateSettingsPatch,
  validatePostHistoryOpts,
  validateCohortTrajectoriesOpts,
  validateTrendsOpts,
  validateTrendsHubOpts,
  validateImpactOpts,
  validateDriversOpts,
  validateTimelineOpts,
  validateDashboardOpts,
  validateDiscographyOpts,
  validatePersonaPayload,
  validateOrgIdentityPayload,
  validateAssignPlatformPayload,
  validateReleaseId,
  validateReleaseGroupPayload,
  validatePostId,
  validateCsvImportOptions,
  validateMilestonePayload,
  validateMilestoneId,
  validateGoalPayload,
  validateGoalId,
  validateAttributionLinkId,
  validateAttributionLinkPayload,
  validateAttributionScanPayload,
  validateAttributionOverlayOpts,
  validateAttributionPostIdsBatch,
  validatePersonaIdOpt,
  validateExportHistoryListOpts,
  validateExportSavePayload,
  validateCapturePlatform,
  validateCaptureCredsPayload,
  validateCaptureThemeVars,
  validateActivityAckPayload,
  validateActivityAckAllOpts,
  validateHealthLoadOpts,
  validateHealthAckEventsPayload,
  validateCoverageOpts,
  validateSuperListenersOpts,
  validateTwitchPresenceOpts,
  validateCommentsIntelOpts,
  validatePitchRoiOpts,
  validateAccountIdOpt,
  validateObservationsOpts,
  validateDeleteReleasesPayload,
  validateDeletePitchRowsPayload,
  validateReassignPitchRowsPayload,
  validateCorrectNumberPayload,
  validateUndoCorrectionPayload,
  validateListCorrectionsPayload,
  validateRestorePitchRowsPayload,
  validateMergeArtistsPayload,
  validateMoveAccountPayload,
  validateArtistToolUndoPayload,
  validateArtistToolHistoryPayload,
  validateInvestigationId,
  validateInvestigationName,
  validateInvestigationPayload,
  validateCompositionId,
  validateCompositionName,
  validateCompositionPayload,
  validateCompositionPatch,
  validateComposeRequest,
  validateStorageCensusOpts,
  validateStoragePruneOpts,
} = require('./shared/validate');
const { withLock, LOCK_PERSONAS, LOCK_RELEASES, LOCK_MILESTONES, LOCK_EXPORT_HISTORY, LOCK_GOALS, LOCK_ATTRIBUTION, LOCK_INVESTIGATIONS, LOCK_REPORT_COMPOSITIONS, LOCK_ORG_IDENTITY, LOCK_POST_GROUPS } = require('./shared/locks');
const { CHANNELS } = require('./ipc-contract');
const { getBasePlatform } = require('./v2/db/helpers/platform');
const { RUN_TYPE } = require('./v2/ingest/scrape-runs-mirror');
const scrapeGate = require('./scrape-gate');
// 154-1: the desktop app does not collect. See electron/collection-switch.js.
const collectionSwitch = require('./collection-switch');
// 154-6 A1 (covers-as-resources): the sha1 keying, the nativeImage downscale
// and the `sa-cover://` reader all live in one module so main.js can register
// the protocol without pulling in this file's handler surface.
const coverProtocol = require('./cover-protocol');
const { guardedCoverFetch } = require('./cover-fetch-guard');
// numbers-17: signed-CDN cover expiry, stable image identity, YouTube hq fallback.
const coverFreshness = require('./v2/db/helpers/cover-freshness');

// Broadcast an activity-surface ping to every open window. Comment scrapes run
// inside this handler file rather than scraper-runner, so they need their own
// emit helper — same semantics, same channel.
//
// Under the platform-scoped session model there is exactly ONE session per
// platform across the whole workspace, so the old per-handle shared-logout
// guard (`_countSharedSessionRefs` / `_sharedLogoutError` / `E_SESSION_SHARED`)
// has been removed. Disconnecting a platform is inherently workspace-wide
// under the new model, and that's how the UI presents it.

// ═══════════════════════════════════════════════════════════════════════════
// A SAVE DIALOG THE READER CAN ALWAYS SEE (blocker B-1, 2026-08-28).
//
// `dialog.showSaveDialog(win, …)` attaches a WINDOW-MODAL SHEET to `win` on
// macOS, and the returned promise does not settle until a human dismisses that
// sheet. So a sheet the reader cannot see is not a slow export — it is a
// PERMANENT one: the renderer's export action is still awaiting the IPC call,
// its busy latch is still set, and the button sits disabled with its label
// unchanged. No file, no error, no toast, no console entry. That is exactly the
// silence the cold usability audit hit on Explore → Report → Export PDF, and it
// is reproducible on demand by presenting the sheet on a window nobody is
// looking at (unfocused, minimised, on another Space, or a driven session).
//
// The rule this helper enforces: NEVER attach a sheet to a window the reader
// cannot see. A window that exists is restored, shown and focused first, so the
// sheet lands somewhere visible; when there is no usable window at all the
// dialog is presented UNPARENTED, which on macOS is an app-modal dialog in its
// own window rather than a sheet attached to nothing.
//
// The renderer side of the same guarantee (a latch that SAYS it is latched, and
// a notice when a dialog has been waiting a long time) lives in
// renderer/social/screens/explore/report/actions.js + view.js.
function _showSaveDialogVisible(win, options) {
  const usable = !!win && typeof win.isDestroyed === 'function' && !win.isDestroyed();
  if (!usable) return dialog.showSaveDialog(options);
  try {
    if (typeof win.isMinimized === 'function' && win.isMinimized()) win.restore();
    if (process.env.SA_UNATTENDED !== '1') {
      if (typeof win.isVisible === 'function' && !win.isVisible()) win.show();
      if (typeof win.focus === 'function') win.focus();
    }
  } catch (err) {
    // Best-effort only: a window that refuses to come forward is still a
    // better parent than none, and the dialog itself must not fail over it.
    log.warn('[save-dialog] could not surface the parent window:', err.message);
  }
  return dialog.showSaveDialog(win, options);
}

// Best-effort: after an account save, assign any platform rows that mirrored in
// with a NULL persona_id to the account's primary persona, so freshly-added
// platforms (e.g. Twitch, YouTube Music) appear on the Personas screen and in
// persona-scoped views instead of vanishing into the unassigned bucket. The
// account write (addAccount/updateAccount) has already awaited the SQLite mirror
// by the time this runs, so the platform rows exist. Never throws — a
// persona-assign failure must not fail the account save itself.
async function _assignNewPlatformsToPrimary(accountId, accountName) {
  if (!accountId) return;
  try {
    const { assignUnassignedPlatformsToPrimary } = require('./v2/write-models/personas');
    await withLock(LOCK_PERSONAS(accountId), () =>
      assignUnassignedPlatformsToPrimary({ accountId, accountName }));
  } catch (err) {
    log.warn(`[accounts] assign new platforms to primary persona failed for ${accountId}: ${err.message}`);
  }
}

// Enumerate accounts that reference a given base platform. Used by the
// renderer's per-platform session card to list "X artists use this session".
function _artistsUsingPlatform(basePlatform) {
  try {
    const { accounts } = store.loadAccounts();
    const refs = [];
    for (const account of (accounts || [])) {
      const platforms = account.platforms || {};
      for (const [key, cfg] of Object.entries(platforms)) {
        const base = getBasePlatform(key);
        if (base !== basePlatform) continue;
        if (!cfg || !cfg.enabled) continue;
        refs.push({
          accountId: account.id,
          accountName: account.name || 'Untitled artist',
          platformKey: key,
          handle: base === 'facebook'
            ? String(cfg.pageId || cfg.username || '').trim()
            : String(cfg.username || '').trim(),
        });
      }
    }
    return refs;
  } catch (_) {
    return [];
  }
}

// v2:outbox:deadLetters payload validation (Stage 2.11). Kept local to this
// file — the contract's file allowlist for this unit does not include
// electron/shared/validate.js.
function _validateOutboxDeadLettersOpts(opts) {
  if (opts === undefined || opts === null) return undefined;
  if (typeof opts !== 'object' || Array.isArray(opts)) {
    throw new Error('Invalid outbox deadLetters opts');
  }
  if (opts.limit === undefined) return undefined;
  const limit = Number(opts.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
    throw new Error('limit must be an integer between 1 and 500');
  }
  return limit;
}

// v2:sync:status / v2:sync:runOnce argument refusal (OS-P4.5). Kept local to
// this file for the same reason `_validateOutboxDeadLettersOpts` is.
//
// BOTH CHANNELS TAKE NOTHING, and "nothing" is enforced rather than assumed.
// The driver is composed in the main process from the app's own database,
// relay config and cloud session; there is no endpoint, key, token, org id or
// device identity a renderer may name. Accepting-and-ignoring an argument is
// how a caller comes to believe in a contract that does not exist, so ANY
// argument — including an explicit `null` — is refused.
function _validateSyncNoArgs(args) {
  if (Array.isArray(args) && args.length > 0) {
    throw new Error('This channel accepts no arguments');
  }
}

// The main-process sync driver singleton (OS-P4.5).
//
// LAZY: nothing is constructed until a channel is actually called, so an app
// that never opens the sync surface pays nothing and a device with no session
// never mints a client.
//
// MEMOIZED ON ITS INPUTS, not just on existence. A driver carries the org,
// device and admin-writer identity it was built with; re-using one after the
// owner signs into a different org, or after the admin-writer designation
// changes, would keep answering with the old wiring. The key below rebuilds
// whenever any of that moves.
let _syncDriverCache = null;
let _syncSecretStoreCache = null;

// THE OUTCOME OF THE LATEST `v2:sync:runOnce` ATTEMPT, held in the MAIN process.
//
// This is the evidence `finalizeLegacyMigration` requires (R6: the legacy
// pairing entry is deleted only after a sync cycle genuinely completed a half).
// It is kept here rather than accepted from the renderer on the migrate channel
// for the obvious reason: a renderer-supplied summary is a renderer ASSERTING it
// synced, and the whole point of requiring evidence is that the assertion is not
// the evidence.
//
// ── LATEST-ATTEMPT-ONLY, AND WHY IT IS NOT "LAST SUMMARY" (terra r2) ────────
//
// This used to hold the last SUMMARY, written on the success path alone. That
// made the variable monotonic in the wrong direction: a green run followed by a
// failing one left the green one in place, because the failing path never
// touched it — so `identity:migrate` could delete the legacy entry on the
// strength of a run that had since stopped working. The entry does not come
// back, and "it worked an hour ago" was never what R6/R15 asked for.
//
// So the rule is now LATEST-ATTEMPT-ONLY, and it holds on every path:
//
//   • a successful attempt records its summary;
//   • a REJECTED attempt records a typed FAILURE, which refuses exactly as an
//     absent record does — the previous record is never left standing;
//   • the record is written BEFORE the best-effort post-sync sweep, so the sweep
//     judges the attempt that just happened rather than the one before it;
//   • each record carries the wiring (`{orgId, installId}`) it ran under, so a
//     proof earned by a previous enrolment cannot be spent by a re-established
//     identity — re-enrolment mints a fresh install id against the SAME org,
//     which an org-only check waves through.
//
// One thing deliberately does NOT record: a call refused by `_validateSyncNoArgs`
// for carrying an argument. No cycle was attempted, and letting a malformed
// renderer call invalidate the main process's own evidence would hand the
// renderer indirect control over the evidence it is not allowed to supply.
let _lastSyncOutcome = null;

// `registerIpcHandlers`'s `_secretStore` is local to that function and the sync
// channels live in `_registerV2Handlers`, so this memoizes its own handle the
// same way the health-check handler above creates one on demand.
//
// ── THE R7 INVARIANT IS KEYED ON *THIS* HANDLE (FU-SY-6 verification round) ──
//
// There are TWO `createSecretStore()` instances in this file: this one, and
// `registerIpcHandlers`'s local `_secretStore` (:1562). That is worth naming,
// because `electron/cloud/session-instance.js` keys its "exactly one cloud
// session" WeakMap on the secret-store OBJECT, so two store objects would mean
// two cloud sessions — two unsynchronized writers of the rotated refresh token
// at ('team','authSession'), which is the failure that revoked the owner's
// session family on 2026-07-05.
//
// IT HOLDS TODAY, and here is exactly why — none of it is luck, but all of it
// is worth checking before either site changes:
//
//   1. `_getSharedCloudSession()` passes THIS handle and nothing else does, so
//      every consumer of the shared session (the team controller's injected
//      `deps.cloudSession`, the sync token supplier, the identity orchestrator)
//      resolves to one instance keyed on one object.
//   2. `_secretStore` at :1562 is handed only to `registerConnectionsHandlers`
//      and the team controller's `secretStore` argument. Neither mints a cloud
//      session; the controller receives its session by injection.
//   3. Two handles are not two states. `createSecretStore` holds no cached blob:
//      every read decrypts from disk on demand (electron/store/secret-store.js
//      `getNamespace`/`getEntry` call `_readDecrypted` per call, :242-247), so
//      the objects are interchangeable VIEWS of one file.
//
// The hazard, stated plainly for whoever edits next: passing `_secretStore`
// (or any newly-created store) into `getSharedCloudSession` would mint a SECOND
// session under a second WeakMap key, silently, with no test failing. If these
// two ever need to be one handle, unify them deliberately — do not "tidy" one
// call site into the other.
function _syncSecretStore() {
  if (_syncSecretStoreCache) return _syncSecretStoreCache;
  try { _syncSecretStoreCache = createSecretStore(); } catch (_) { _syncSecretStoreCache = null; }
  return _syncSecretStoreCache;
}

// THE ONE MAIN-PROCESS CLOUD SESSION (U1 / R7).
//
// Before U1 the team controller constructed the only instance and this file's
// token supplier deliberately did NOT construct a second one — for the right
// reason (two writers of the rotated refresh token is what revoked the owner's
// session family on 2026-07-05) with the wrong consequence: the supplier could
// not refresh, so sync went green at sign-in and started failing HTTP 401 about
// one token lifetime later until something else happened to open Team & Devices
// and run the controller's own restore.
//
// The fix is a SHARED instance, not a second one. `electron/cloud/session-instance.js`
// mints exactly one per secret store; the controller receives it by injection and
// the supplier below reads through it, so every rotation still lands on the one
// serialized write chain that owns `('team','authSession')`.
// ---------------------------------------------------------------------------
// FU-SY-6 — THE IN-APP SYNC MASTER SWITCH.
//
// The v2 sync client, the cloud session and the in-app identity surface arrive
// in this tree as an INTEGRATION, not as an enablement. Everything below the
// IPC boundary is wired and reachable, and every live call is refused until the
// owner explicitly turns it on.
//
// ONE FLAG, THREE STATES. `settings.inappSyncEnabled` is read through the
// validated settings store (`electron/shared/validate.js` allow-lists it with a
// STRICT boolean check, so no string, number or null can ever be persisted into
// it by the app itself):
//
//   · an explicit boolean      → that boolean, and nothing else. `false` is a
//                                real kill switch: it turns the whole surface
//                                off again, in this process, immediately.
//   · ABSENT                   → `INAPP_SYNC_DEFAULT_ENABLED` (see below).
//   · present but NOT boolean  → OFF. Only a hand-edited settings file can
//                                produce this shape, and garbage is not
//                                permission to sync.
//
// And the whole read is inside a try/catch at every call site, so a store that
// throws, a settings object that detonates on property access, and a null
// settings object are all OFF. There is no shape of BROKEN state that reads ON.
//
// THE DEFAULT — OWNER RULING, FU-SY-9 step 6 ENABLE GATE, 2026-08-10
// (`ops/plan-102/EXECUTION-LOG.md`): "PASS, SCOPED TO 1.0.2. Team sync is
// ENABLED in the 1.0.2 build." So the ABSENT default flipped from OFF to ON
// here, and that is the entire behavioural change: an install that has never
// expressed a preference now gets the feature.
//
// WHY THE DEFAULT AND NOT A ONE-TIME SEEDED WRITE. Seeding the key at boot
// would have to decide what a fresh install versus an upgraded one means, would
// write to settings.json on a path that today only reads, and would leave the
// owner's explicit `false` one migration bug away from being overwritten. A
// default is inspectable, revertible by editing one constant, and cannot race a
// user's own write.
//
// WHAT THE DEFAULT DOES NOT DO. It does not sign anyone in and it does not
// hand anyone the evidence-writer role. A device with no cloud session skips
// BOTH halves of every cycle as `E_SYNC_NO_SESSION`
// (`electron/v2/sync/sync-driver.js:107`), which is the gate that actually
// keeps a fresh install inert; a device that is not the designated writer is
// pull-only. Turning the flag on opens the SURFACE, not the door.
//
// FAIL-CLOSED AND HONEST. A gated site never fakes success and never reports
// 'synced'. Each one answers with a typed refusal that says the feature is off,
// so the renderer can say the true thing instead of inventing a reason.
//
// THE RENDERER TOGGLE. Settings › Account owns the owner-facing control
// (`renderer/social/screens/settings/account.js`, action
// `identity-sync-switch`), and it writes through the validated settings patch
// channel like every other setting. Before it existed, enabling sync on a
// teammate's Mac meant hand-editing a JSON file inside that install's userData
// directory — an instruction that cannot honestly be given to a coworker.
// ---------------------------------------------------------------------------
const INAPP_SYNC_SETTING_KEY = 'inappSyncEnabled';
const INAPP_SYNC_DISABLED_CODE = 'E_INAPP_SYNC_DISABLED';
const INAPP_SYNC_DISABLED_MESSAGE = 'In-app sync is turned off on this Mac.';

// The 1.0.2 default for an install that has never set the key. Scoped to this
// build by the owner ruling above; flipping this one constant back to `false`
// restores the FU-SY-6 posture in full, with no other edit.
const INAPP_SYNC_DEFAULT_ENABLED = true;

/**
 * The PURE half of the switch: given an already-loaded settings object, is the
 * in-app sync surface enabled?
 *
 * THIS FUNCTION IS ALLOWED TO THROW, and that is load-bearing. The property
 * read below is the first thing it does, so a hostile or broken settings object
 * (a Proxy that throws on `get`, say) detonates HERE and the caller's catch
 * turns it into OFF. Probing with `hasOwnProperty` first would sidestep the
 * `get` trap entirely and hand a broken store the ON default.
 *
 * @param {object|null} settings  the object `store.loadSettings()` returned
 * @returns {boolean}
 */
function _inappSyncEnabledFrom(settings) {
  if (!settings) return false;
  const value = settings[INAPP_SYNC_SETTING_KEY];
  if (typeof value === 'boolean') return value;
  if (value === undefined) return INAPP_SYNC_DEFAULT_ENABLED;
  // Present and not a boolean — only a hand-edited file gets here.
  return false;
}

/**
 * Is the in-app sync surface enabled on this Mac?
 *
 * @returns {boolean}
 */
function _inappSyncEnabled() {
  try {
    return _inappSyncEnabledFrom(store.loadSettings());
  } catch (_) {
    // A settings store that cannot be read is not permission to sync.
    return false;
  }
}

/** The typed refusal every gated site raises or reports. */
function _inappSyncDisabledError() {
  const err = new Error(INAPP_SYNC_DISABLED_MESSAGE);
  err.code = INAPP_SYNC_DISABLED_CODE;
  return err;
}

/** The V2-family envelope (bare `{ error }`, plus the code and the reason). */
/** 1.7: the old observation push runs only when settings.observationDrain === true. */
function _observationDrainOn() {
  try {
    const settings = store.loadSettings();
    return !!settings && settings.observationDrain === true;
  } catch (_) {
    return false;
  }
}

/** Typed "sync off" answer for a press / cadence that is not allowed to push observations. */
function _syncOffEnvelope() {
  return { error: 'Team sync is off', code: 'E_SYNC_OFF', enabled: false };
}

function _inappSyncDisabledEnvelope() {
  return { error: INAPP_SYNC_DISABLED_MESSAGE, code: INAPP_SYNC_DISABLED_CODE, enabled: false };
}

/**
 * A `SyncStatus`-shaped answer for a device whose sync is switched off.
 *
 * Shaped exactly like `sync-driver.getStatus()` so the renderer's status view
 * reads one shape, and every count is 0 with `error` set — never a silent
 * zeroed status, which is what "everything is fine" looks like.
 */
function _inappSyncDisabledStatus() {
  return {
    role: null,
    deviceId: null,
    adminWriterDeviceId: null,
    orgId: null,
    outbox: { pending: 0, in_flight: 0, acked: 0, dead_letter: 0 },
    deadLetters: 0,
    watermark: 0,
    pullCursor: 0,
    receipts: 0,
    quarantined: 0,
    lastRun: null,
    enabled: false,
    error: { code: INAPP_SYNC_DISABLED_CODE, detail: INAPP_SYNC_DISABLED_MESSAGE },
  };
}

function _getSharedCloudSession() {
  const { getSharedCloudSession } = require('./cloud/session-instance');
  return getSharedCloudSession({
    secretStore: _syncSecretStore(),
    describeConfig: () => {
      try { return require('./team/relay-config').describeRelayConfig(); } catch (_) { return null; }
    },
  });
}

function _syncTokenSupplier(secretStore) {
  // A LIVE token, obtained through the shared cloud session (R7).
  //
  // This is the supplier `electron/v2/sync/live-callers.js:53-88` documents as
  // the intended production one — `getClient()` → `restore()` once per app start
  // → `auth.getSession()` — and records was not the one wired. The stored access
  // token remains the FALLBACK when no client can be minted, so a config-refused
  // or supabase-js-less process behaves exactly as it did before; what changed is
  // that the ordinary path now returns a token that is actually current.
  const { makeAccessTokenSupplier } = require('./cloud/session-instance');
  return makeAccessTokenSupplier(_getSharedCloudSession(), { secretStore });
}

function _resolveSyncIdentity(secretStore) {
  const { resolveSyncWiring } = require('./v2/sync/sync-identity');
  const settings = (() => { try { return store.loadSettings() || {}; } catch (_) { return {}; } })();
  // R6: the session half now comes from ('team','cloudIdentity') — the new-schema
  // entry the in-app identity flow writes — instead of ('team','session'), whose
  // payload belongs to the RETIRED relay schema and whose `orgId` names an
  // `org_peers` row in a project that no longer exists. Two writers still produce
  // that legacy entry (`_finalizePairing` and `_joinPoll`), so reading it here is
  // how a stale pairing used to silently outrank a valid cloud identity.
  //
  // The DERIVATION is untouched: `resolveSyncWiring` still reads `session.orgId`
  // and nothing else off this object, and it stays byte-stable. U1 changes what
  // the three sources CONTAIN, never how they are combined.
  const session = (() => {
    try {
      const { IDENTITY_NAMESPACE, IDENTITY_ENTRY } = require('./identity/identity-store');
      return (secretStore && typeof secretStore.getEntry === 'function'
        && secretStore.getEntry(IDENTITY_NAMESPACE, IDENTITY_ENTRY)) || null;
    } catch (_) { return null; }
  })();
  const identity = (() => {
    try { return require('./store/device-key-store').getIdentity(); } catch (_) { return null; }
  })();

  // THE DERIVATION ITSELF LIVES IN electron/v2/sync/sync-identity.js (OS-P5
  // review F2). This function keeps the IMPURE half — reading the settings
  // store, the secret store and the device-key store — and hands the three
  // values to the one pure function that turns them into the driver's wiring.
  // The lift is behaviour-preserving: the same expressions, moved, so the
  // two-instance rehearsal harness can run the app's derivation instead of a
  // lookalike that disagreed about `deviceId` vs `installId`.
  return resolveSyncWiring({ settings, session, identity });
}

/**
 * SD-60 — may the AUTO-SCRAPE SCHEDULER fire on this Mac?
 *
 * The IMPURE half of `electron/v2/sync/scheduled-capture-gate.js`: it gathers
 * the master switch and the sync wiring from the same readers the sync lane
 * uses, and hands them to the one pure decision function. Every gather is
 * individually caught, and a gather that fails hands `null` down rather than
 * throwing — an unresolved role FIRES (see that file's header), so a broken
 * settings store can never silently stop the owner's collection.
 *
 * Scheduled runs only. `main.js#runSchedulerCheck` is the sole caller; manual
 * collection never consults this.
 *
 * @returns {{allow:boolean, code:string|null, reason:string}}
 */
function _scheduledCaptureWriterGate() {
  const { resolveScheduledCaptureGate } = require('./v2/sync/scheduled-capture-gate');

  let enabled = false;
  try { enabled = _inappSyncEnabledFrom(store.loadSettings()); } catch (_) { enabled = false; }
  if (!enabled) return resolveScheduledCaptureGate({ inappSyncEnabled: false, wiring: null });

  let wiring = null;
  try { wiring = _resolveSyncIdentity(_syncSecretStore()); } catch (_) { wiring = null; }
  return resolveScheduledCaptureGate({ inappSyncEnabled: true, wiring });
}

function _getSyncDriver(secretStore) {
  // FU-SY-6 GATE 1 — the structural fence. A disabled device REFUSES TO
  // CONSTRUCT the driver, so nothing under electron/v2/sync/** is even loaded
  // by this path, let alone given a database handle or a token supplier. This
  // is deliberately the LAST line of defence rather than the only one: both
  // callers check the flag first so their answer can name the real reason,
  // and this refusal is what holds if a future caller forgets.
  if (!_inappSyncEnabled()) return null;

  const { getDbSafe } = require('./v2/db/helpers/db-safe');
  const db = getDbSafe();
  if (!db) return null;

  const wiring = _resolveSyncIdentity(secretStore);
  const key = JSON.stringify([wiring.orgId, wiring.deviceId, wiring.installId, wiring.adminWriterDeviceId]);
  if (_syncDriverCache && _syncDriverCache.key === key && _syncDriverCache.db === db) {
    return _syncDriverCache.driver;
  }

  const { describeRelayConfig } = require('./team/relay-config');
  const { makeSyncDriver } = require('./v2/sync/sync-driver');
  // A REFUSED CONFIG IS NOT AN EXCEPTION HERE. It is handed to the driver as-is
  // and becomes a typed `E_SYNC_CONFIG_REFUSED` skip on both halves, which is
  // what an operator can act on — unlike a thrown error from a status read.
  const driver = makeSyncDriver({
    db,
    config: (() => { try { return describeRelayConfig(); } catch (_) { return null; } })(),
    getAccessToken: _syncTokenSupplier(secretStore),
    settings: wiring.settings,
    deviceId: wiring.deviceId,
    adminWriterDeviceId: wiring.adminWriterDeviceId,
    orgId: wiring.orgId,
    installId: wiring.installId,
  });
  _syncDriverCache = { key, db, driver };
  return driver;
}

function _broadcastActivityFromMain(reason, runId) {
  try {
    const wins = BrowserWindow.getAllWindows();
    for (const w of wins) {
      if (!w.isDestroyed()) {
        w.webContents.send(CHANNELS.ACTIVITY.UPDATE, { reason, runId: runId || null, at: new Date().toISOString() });
      }
    }
  } catch (_) { /* test contexts without BrowserWindow */ }
}

// Keys that are always secrets — redacted with has* + *Suffix booleans.
const EXPLICIT_SECRET_KEYS = ['apifyToken', 'youtubeApiKey', 'facebookAccessToken', 'twitchClientSecret'];
// Pattern match so any future key containing "token/secret/password/apikey"
// in any casing is redacted by default. New engineers cannot accidentally
// leak a new credential to the renderer.
const SECRET_KEY_PATTERN = /token|secret|password|apikey|api_key/i;

function isGeneratedSecretMarker(key) {
  return EXPLICIT_SECRET_KEYS.some((secretKey) => {
    const hasKey = `has${secretKey[0].toUpperCase()}${secretKey.slice(1)}`;
    return key === hasKey || key === `${secretKey}Suffix`;
  });
}

function redactSettingsForRenderer(settings) {
  const safe = { ...settings };
  // Explicit secrets: expose "has*" + "*Suffix" for UI, strip raw value.
  for (const key of EXPLICIT_SECRET_KEYS) {
    const hasKey = `has${key[0].toUpperCase()}${key.slice(1)}`;
    const suffixKey = `${key}Suffix`;
    if (safe[key]) {
      safe[hasKey] = true;
      safe[suffixKey] = String(safe[key]).slice(-4);
      delete safe[key];
    } else {
      safe[hasKey] = false;
    }
  }
  // Pattern-matched unknown secrets: just strip.
  for (const key of Object.keys(safe)) {
    if (EXPLICIT_SECRET_KEYS.includes(key)) continue;
    if (isGeneratedSecretMarker(key)) continue;
    if (SECRET_KEY_PATTERN.test(key) && typeof safe[key] === 'string' && safe[key].length > 0) {
      delete safe[key];
    }
  }
  return safe;
}

/**
 * Pure URL policy check for open-external. Exported for unit testing.
 * Returns true if the URL is safe to pass to shell.openExternal(), false otherwise.
 */
function _isAllowedExternalUrl(url) {
  if (typeof url !== 'string') return false;
  let parsed;
  try {
    parsed = new URL(url);
  } catch (_) {
    return false;
  }
  // Only allow https — desktop app has no reason to open cleartext HTTP.
  if (parsed.protocol !== 'https:') return false;
  // Block credentials embedded in URL (user:pass@host).
  if (parsed.username || parsed.password) return false;

  // WHATWG URL keeps brackets for IPv6 literals (e.g. [::1], [::]).
  const host = parsed.hostname;

  // Loopback, unspecified, and .local mDNS.
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||    // bare form (defensive)
    host === '[::1]' ||  // WHATWG bracketed loopback
    host === '[::]' ||   // IPv6 unspecified address
    /^127\./.test(host) ||
    host.endsWith('.local')
  ) return false;

  // 0.0.0.0/8 (whole block, not just the any-address).
  if (/^0\./.test(host)) return false;

  // RFC 1918 private ranges.
  if (
    /^10\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^192\.168\./.test(host)
  ) return false;

  // Link-local IPv4 169.254.0.0/16 — includes cloud metadata 169.254.169.254.
  if (/^169\.254\./.test(host)) return false;

  // IPv6 link-local fe80::/10 (fe80–febf). WHATWG brackets IPv6 literals.
  if (/^\[fe[89ab]/i.test(host)) return false;

  // IPv6 ULA fc00::/7 (fc00–fdff).
  if (/^\[f[cd]/i.test(host)) return false;

  // IPv4-mapped IPv6 ::ffff:0:0/96. WHATWG canonicalizes dotted notation to
  // hex groups (e.g. [::ffff:a9fe:a9fe]). Blanket deny; includes public
  // addresses, which is acceptable — the app has no reason to open mapped addrs.
  if (/^\[::ffff:/i.test(host)) return false;

  return true;
}

/**
 * Policy for the artist-update "Open in mail app" path (xss-a-r2-2). The
 * general open-external gate is https-only, so a mailto: draft needs its own
 * channel: bare `mailto:` (no host/recipient authority tricks), a length cap,
 * and no raw control characters. Exported for unit testing.
 */
const MAILTO_MAX_LENGTH = 6000;
function _isAllowedMailtoUrl(url) {
  if (typeof url !== 'string' || url.length > MAILTO_MAX_LENGTH) return false;
  if (!/^mailto:/i.test(url)) return false;
  if (/[\u0000-\u001f\u007f\s]/.test(url)) return false;
  let parsed;
  try {
    parsed = new URL(url);
  } catch (_) {
    return false;
  }
  if (parsed.protocol !== 'mailto:') return false;
  // The only caller is the artist-update draft: `mailto:?subject=&body=`. No
  // recipient (so no address smuggled into the path) and no other header such
  // as attach=, cc= or bcc=.
  if (parsed.pathname !== '') return false;
  for (const key of parsed.searchParams.keys()) {
    if (key !== 'subject' && key !== 'body') return false;
  }
  return true;
}

// Allowlisted roots a renderer-supplied import/open path must sit under. Covers
// every place a user realistically keeps a CSV or opens an export, while
// blocking arbitrary reads (/etc/passwd, ~/.ssh, Keychain, …). app.getPath can
// throw for an unconfigured location, so each lookup is guarded. (DEEP-005/023)
function _userFileRoots() {
  const os = require('os');
  const roots = [];
  for (const name of ['downloads', 'documents', 'desktop', 'userData', 'temp']) {
    try { const p = app.getPath(name); if (p) roots.push(p); } catch (_) { /* unavailable */ }
  }
  try { roots.push(os.tmpdir()); } catch (_) { /* unavailable */ }
  return roots;
}

// fix16 ipc-guard (ipc-surface-r1-4): pathIsUnder compares path strings only,
// so a symlink under Downloads/tmp pointing at /etc/hosts or ~/.ssh passed the
// DEEP-005/023 containment. Resolve the candidate (and the roots, since
// macOS's tmpdir is itself behind /var → /private/var) before comparing.
// Returns the real path when it is contained, else null (also when missing).
function _realPathUnderUserRoots(candidate) {
  if (typeof candidate !== 'string' || !candidate) return null;
  let real;
  try { real = fs.realpathSync(candidate); } catch (_) { return null; }
  const roots = [];
  for (const r of _userFileRoots()) {
    roots.push(r);
    try { roots.push(fs.realpathSync(r)); } catch (_) { /* root may not exist */ }
  }
  return pathIsUnder(roots, real) ? real : null;
}

// The only file types the app itself exports (export:save / export:copy-link
// write .pdf .html .csv .xlsx; "Add to Calendar" writes .ics). export:open
// refuses anything else, so a ledger row can never hand an .app / .command /
// .pkg to shell.openPath.
const OPENABLE_EXPORT_EXTS = Object.freeze(['.pdf', '.html', '.csv', '.xlsx', '.ics']);

// Size-capped LRU sweep of the cover-cache dir: covers are re-fetchable, so
// evicting the oldest-by-mtime beyond the cap is non-destructive. Best-effort —
// never throws. Exported so main.js can sweep once at boot. (DEEP-038)
const MAX_COVER_CACHE_FILES = 1500;
function sweepCoverCache({ maxFiles = MAX_COVER_CACHE_FILES } = {}) {
  // 154-6 A1: the downscaled variants live in their own dir and are just as
  // re-fetchable, so the janitor bounds BOTH under the same cap rather than
  // leaving the new one to grow forever.
  _sweepOneCoverDir('cover-cache', maxFiles);
  _sweepOneCoverDir(coverProtocol.SMALL_DIR, maxFiles);
}
function _sweepOneCoverDir(dirName, maxFiles) {
  try {
    const cacheDir = path.join(app.getPath('userData'), dirName);
    let names;
    try { names = fs.readdirSync(cacheDir); } catch (_) { return; }
    if (names.length <= maxFiles) return;
    const stats = [];
    for (const name of names) {
      if (name.endsWith('.tmp')) continue; // in-flight writes
      try { stats.push({ full: path.join(cacheDir, name), mtime: fs.statSync(path.join(cacheDir, name)).mtimeMs }); } catch (_) { /* skip */ }
    }
    if (stats.length <= maxFiles) return;
    stats.sort((a, b) => a.mtime - b.mtime); // oldest first
    const toRemove = stats.length - maxFiles;
    for (let i = 0; i < toRemove; i++) {
      try { fs.rmSync(stats[i].full, { force: true }); } catch (_) { /* already gone */ }
    }
  } catch (_) { /* never throw from a best-effort janitor */ }
}

// ---------------------------------------------------------------------------
// 154-6 A1 — the SMALL cover variant.
//
// `cover-cache/<sha1>` keeps the verbatim original (unchanged; the export and
// report surfaces still want the full-resolution self-contained bytes).
// `cover-cache-small/<sha1>.jpg|.png` is what the app actually paints, and it
// is what `sa-cover://<sha1>` serves. Both are best-effort: a cover that will
// not decode simply has no small variant and the caller falls back to the
// original data URL, exactly as before this change.
// ---------------------------------------------------------------------------

// Split a stored `data:<type>;base64,<payload>` string back into bytes.
function _bytesFromDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl);
  if (!m) return null;
  try {
    return { buffer: Buffer.from(m[2], 'base64'), contentType: m[1] };
  } catch (_) {
    return null;
  }
}

// Produce (and cache, if it is not already there) the small variant for `key`.
// Returns { coverUrl, dataUrl } — the second is the DOWNSCALED data URL, which
// is what the export/report surfaces receive: self-contained HTML still works,
// it just no longer carries a 6 MB master per thumbnail. Returns null when no
// small variant could be made.
function _smallCoverPayload(key, sourceBytes) {
  let userDataDir;
  try { userDataDir = app.getPath('userData'); } catch (_) { return null; }
  const existing = coverProtocol.resolveCoverFile(coverProtocol.coverUrlFor(key), userDataDir);
  if (existing) {
    try {
      const bytes = fs.readFileSync(existing.file);
      return {
        coverUrl: coverProtocol.coverUrlFor(key),
        dataUrl: `data:${existing.contentType};base64,${bytes.toString('base64')}`,
      };
    } catch (_) { /* unreadable — re-derive below */ }
  }
  if (!sourceBytes || !sourceBytes.buffer) return null;
  const small = coverProtocol.downscaleCoverBuffer(sourceBytes.buffer, sourceBytes.contentType);
  if (!small) return null;
  coverProtocol.writeSmallCover(userDataDir, key, small);
  return {
    coverUrl: coverProtocol.coverUrlFor(key),
    dataUrl: `data:${small.contentType};base64,${small.buffer.toString('base64')}`,
  };
}

// ---------------------------------------------------------------------------
// numbers-17 — STABLE-PATH COVER ALIASES.
//
// Each sweep re-signs a post's Instagram/Facebook/TikTok cover: same image
// path, new host shard + query, so a new sha1 key and (before this) a new
// fetch — and once the ~1-5 day signature lapsed, a 403 and the platform tile.
// When a cover is on disk we also give it a second NAME derived from the
// signature-free identity (cover-freshness.stableCoverId). A later or expired
// link for the same image then resolves from disk with no fetch at all. The
// names are hard links (no extra bytes) inside the same two cache dirs, so
// the existing sweep, the sa-cover:// protocol and the sync readers see
// ordinary cache files.
// ---------------------------------------------------------------------------
function _coverAliasKey(url) {
  const sid = coverFreshness.stableCoverId(url);
  return sid ? coverProtocol.coverKey(`stable:${sid}`) : null;
}

function _linkQuiet(from, to) {
  try {
    if (fs.existsSync(to)) return true;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.linkSync(from, to);
    return true;
  } catch (_) {
    return false;
  }
}

// Give the cached files for `key` their stable alias name (best-effort).
function _recordCoverAlias(url, key) {
  const aliasKey = _coverAliasKey(url);
  if (!aliasKey || aliasKey === key) return;
  let userDataDir;
  try { userDataDir = app.getPath('userData'); } catch (_) { return; }
  const small = coverProtocol.resolveCoverFile(coverProtocol.coverUrlFor(key), userDataDir);
  if (small) _linkQuiet(small.file, coverProtocol.smallCoverPath(userDataDir, aliasKey, small.contentType));
  const orig = path.join(userDataDir, coverProtocol.ORIGINAL_DIR, key);
  if (fs.existsSync(orig)) _linkQuiet(orig, path.join(userDataDir, coverProtocol.ORIGINAL_DIR, aliasKey));
}

// A cover cached under ANOTHER link for the same image: adopt it under this
// link's own key (hard links again) and answer exactly as a cache hit would.
// Returns the media:cover reply, or null when nothing is on disk.
function _coverFromAlias(url, key) {
  const aliasKey = _coverAliasKey(url);
  if (!aliasKey || aliasKey === key) return null;
  let userDataDir;
  try { userDataDir = app.getPath('userData'); } catch (_) { return null; }
  const small = coverProtocol.resolveCoverFile(coverProtocol.coverUrlFor(aliasKey), userDataDir);
  if (small) {
    _linkQuiet(small.file, coverProtocol.smallCoverPath(userDataDir, key, small.contentType));
    const own = _smallCoverPayload(key, null);
    if (own) return { key, ...own };
    const via = _smallCoverPayload(aliasKey, null);
    return via ? { key: aliasKey, ...via } : null;
  }
  const origAlias = path.join(userDataDir, coverProtocol.ORIGINAL_DIR, aliasKey);
  try {
    const cached = fs.readFileSync(origAlias, 'utf8');
    if (cached && cached.startsWith('data:image/')) {
      _linkQuiet(origAlias, path.join(userDataDir, coverProtocol.ORIGINAL_DIR, key));
      return { key, dataUrl: cached };
    }
  } catch (_) { /* no alias on disk */ }
  return null;
}

// ═══════════════════════════════════════════════════════════════════════════
// 1.6 WAVE-1 READS (optimize-16 w1c, unit 1.9, 2026-09-25; DESIGN-1.6 §8).
//
// briefing:weekly, collection:{status,queue,coverage,ledger,schedule},
// posts:performance, theme:a11y (+ the theme:a11y:changed push, G-RT) and
// cover:wells (G-AMB). The contract comment in ipc-contract.js is the shape
// reference; this block is the boundary.
//
// READ-ONLY. Every statement below is a SELECT on the database handle, one
// JSON read (scheduler-state.json, via schedule-truth's reader), one settings
// read, or one read of an already-cached local cover image. Nothing writes,
// fetches, polls, schedules or starts a run, and nothing here is reachable
// from the collection path.
//
// NEVER THROWS ACROSS THE BRIDGE. _w1Wrap turns every refusal into
// { error, code }: E_SENDER (validateSender refused the frame), E_INVALID (a
// malformed argument), E_UNKNOWN_ACCOUNT / E_UNKNOWN_RELEASE (well-formed, but
// no live artist or release in this workspace's database), E_NO_DB, E_READ.
//
// THE CLOCK is the main process's wall clock (collector-status: "the IPC
// layer passes the wall clock"). The renderer cannot pass `now`: a stale view
// must never be able to make old collection look fresh.
// ═══════════════════════════════════════════════════════════════════════════

const WAVE1_LIMITS = Object.freeze({
  POST_IDS: 200,
  GROUPS: 100,
  GROUP_SIZE: 50,
  GROUP_IDS: 500,
  RECENT_DEFAULT: 30,
  RECENT_MAX: 200,
  PLATFORMS: 24,
  COVERAGE_WEEKS: 26, // coverage-map MAX_WEEKS (DESIGN-1.6 §5.8)
  WIDTH_MIN: 320,
  WIDTH_MAX: 10000,
  LEDGER_WEEKS: 52,
  LEDGER_SPAN_DAYS: 366,
  WELLS_CACHE: 256,
  WELLS_EDGE: 48, // DESIGN-1.6 §2.3: extraction runs on a 48×48 downscale
  WELLS_CANDIDATES: 8, // wells + the next bins, for the renderer's olive replacement
});

// Settings the collection read models read — and nothing else crosses into
// them (settings also hold secrets; see redactSettingsForRenderer).
const WAVE1_SCHEDULE_SETTING_KEYS = Object.freeze([
  'autoScrapeEnabled', 'autoScrapeHour', 'autoScrapePerArtist', 'teamSyncEnabled', 'workspaceTimezone',
]);

// Streaming catalogs are releases, not posts; presentation/post-performance.js
// never judges them (its CATALOG set). Mirrored here only so `recent` counts
// judgeable uploads.
const WAVE1_CATALOG_BASES = Object.freeze(['spotify', 'youtubemusic']);

class Wave1Refusal extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
const _w1Invalid = (message) => new Wave1Refusal('E_INVALID', message);

// Test seams ONLY (tests/opt-w1c-u19-*.test.js): { db, now, settings,
// userDataDir, nativeTheme, decodeCover }. Production never sets them.
let _w1Seams = null;
const _coverWellsCache = new Map();
let _a11yLastKey = null;
let _a11yListening = false;

function _setWave1ReadSeamsForTests(seams) {
  _w1Seams = seams && typeof seams === 'object' ? seams : null;
  _coverWellsCache.clear();
  _a11yLastKey = null;
}

function _w1Has(key) {
  return !!_w1Seams && Object.prototype.hasOwnProperty.call(_w1Seams, key);
}

function _w1Db() {
  if (_w1Has('db')) return _w1Seams.db || null;
  try { return require('./v2/db/helpers/db-safe').tryDb(); } catch (_) { return null; }
}

function _w1RequireDb() {
  const db = _w1Db();
  if (!db) throw new Wave1Refusal('E_NO_DB', 'Database unavailable');
  return db;
}

function _w1Now() {
  if (_w1Has('now') && typeof _w1Seams.now === 'string') return _w1Seams.now;
  return new Date().toISOString();
}

// Today as a Central day (the product's day everywhere; collector-status ctDay).
function _w1Today() {
  const now = _w1Now();
  const { ctDay } = require('./v2/read-models/presentation/collection/collector-status');
  return ctDay(now) || now.slice(0, 10);
}

function _w1UserDataDir() {
  if (_w1Has('userDataDir')) return _w1Seams.userDataDir;
  try { return app.getPath('userData'); } catch (_) { return null; }
}

// Wrap one handler: sender check, then the body; every failure is an answer.
function _w1Wrap(channel, body) {
  return async (event, ...args) => {
    try {
      validateSender(event);
    } catch (err) {
      return { error: (err && err.message) || 'Blocked IPC', code: 'E_SENDER' };
    }
    try {
      return await body(...args);
    } catch (err) {
      if (err instanceof Wave1Refusal) return { error: err.message, code: err.code };
      log.warn(`[${channel}] read failed:`, err && err.message);
      return { error: (err && err.message) || 'Read failed', code: 'E_READ' };
    }
  };
}

function _w1Opts(opts, channel) {
  if (opts === undefined || opts === null) return {};
  if (typeof opts !== 'object' || Array.isArray(opts)) throw _w1Invalid(`Invalid ${channel} options`);
  return opts;
}

function _w1AccountShape(accountId) {
  try {
    validateAccountId(accountId);
  } catch (err) {
    throw _w1Invalid(err.message);
  }
  return accountId;
}

// "Owned by the workspace": a live (not archived) artist in this database.
function _w1LiveAccount(db, accountId) {
  const row = db.prepare('SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL').get(accountId);
  if (!row) throw new Wave1Refusal('E_UNKNOWN_ACCOUNT', 'No such artist in this workspace');
  return accountId;
}

// null/undefined = every live artist; anything else must name one.
function _w1AccountOrAll(accountId) {
  if (accountId === undefined || accountId === null) return null;
  return _w1AccountShape(accountId);
}

function _w1Int(v, name, lo, hi) {
  if (!Number.isInteger(v) || v < lo || v > hi) throw _w1Invalid(`Invalid ${name}: expected a whole number ${lo}–${hi}`);
  return v;
}

function _w1Bool(v, name) {
  if (typeof v !== 'boolean') throw _w1Invalid(`Invalid ${name}: expected true or false`);
  return v;
}

const _W1_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const _W1_INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

function _w1Day(v, name) {
  if (typeof v !== 'string' || !_W1_DAY_RE.test(v)) throw _w1Invalid(`Invalid ${name}: expected YYYY-MM-DD`);
  const t = Date.parse(`${v}T00:00:00Z`);
  if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== v) throw _w1Invalid(`Invalid ${name}: not a calendar day`);
  return v;
}

function _w1DayOrInstant(v, name) {
  if (typeof v === 'string' && _W1_DAY_RE.test(v)) return _w1Day(v, name);
  if (typeof v !== 'string' || v.length > 40 || !_W1_INSTANT_RE.test(v) || !Number.isFinite(Date.parse(v))) {
    throw _w1Invalid(`Invalid ${name}: expected YYYY-MM-DD or an ISO instant`);
  }
  return v;
}

function _w1PostIdList(v, name, max) {
  if (!Array.isArray(v) || v.length === 0 || v.length > max) throw _w1Invalid(`Invalid ${name}: expected 1–${max} post ids`);
  const out = [];
  const seen = new Set();
  for (const id of v) {
    if (!Number.isInteger(id) || id <= 0) throw _w1Invalid(`Invalid ${name}: every post id is a positive whole number`);
    if (!seen.has(id)) { seen.add(id); out.push(id); }
  }
  return out;
}

const _W1_PLATFORM_RE = /^[a-z][a-z0-9_]{0,39}$/;
function _w1Platforms(v) {
  if (!Array.isArray(v) || v.length === 0 || v.length > WAVE1_LIMITS.PLATFORMS) {
    throw _w1Invalid(`Invalid platform: expected 1–${WAVE1_LIMITS.PLATFORMS} platform keys`);
  }
  for (const p of v) {
    if (typeof p !== 'string' || !_W1_PLATFORM_RE.test(p)) throw _w1Invalid('Invalid platform key');
  }
  return [...new Set(v)];
}

function _w1CollectionOpts(opts, channel) {
  const o = _w1Opts(opts, channel);
  const out = {};
  if (o.appleDemographicsRequired !== undefined && o.appleDemographicsRequired !== null) {
    out.appleDemographicsRequired = _w1Bool(o.appleDemographicsRequired, 'appleDemographicsRequired');
  }
  return out;
}

function _w1ScheduleSettings() {
  let s = null;
  try {
    s = _w1Has('settings') ? _w1Seams.settings : store.loadSettings();
  } catch (_) {
    s = null;
  }
  if (!s || typeof s !== 'object') return null;
  const out = {};
  for (const k of WAVE1_SCHEDULE_SETTING_KEYS) {
    if (Object.prototype.hasOwnProperty.call(s, k)) out[k] = s[k];
  }
  return out;
}

// ── G-RT: nativeTheme accessibility ─────────────────────────────────────────

function _w1NativeTheme() {
  if (_w1Has('nativeTheme')) return _w1Seams.nativeTheme || null;
  try {
    const e = require('electron');
    return e && typeof e === 'object' ? e.nativeTheme || null : null;
  } catch (_) {
    return null;
  }
}

// A value the OS does not report is null, never false (absent ≠ off).
function _readThemeA11y() {
  const nt = _w1NativeTheme();
  const rt = nt && typeof nt.prefersReducedTransparency === 'boolean' ? nt.prefersReducedTransparency : null;
  const ic = nt && typeof nt.shouldUseHighContrastColors === 'boolean' ? nt.shouldUseHighContrastColors : null;
  return { reducedTransparency: rt, increasedContrast: ic, reduceTransparency: rt, increaseContrast: ic };
}

const _a11yKey = (v) => `${v.reducedTransparency}|${v.increasedContrast}`;

// nativeTheme 'updated' also fires for light/dark changes: push only when one
// of the two accessibility values actually changed.
function _onNativeThemeUpdated() {
  const v = _readThemeA11y();
  const key = _a11yKey(v);
  if (key === _a11yLastKey) return false;
  _a11yLastKey = key;
  let wins = [];
  try { wins = BrowserWindow.getAllWindows(); } catch (_) { wins = []; }
  for (const w of wins) {
    try {
      if (w && !(typeof w.isDestroyed === 'function' && w.isDestroyed()) && w.webContents) {
        w.webContents.send(CHANNELS.THEME.A11Y_CHANGED, v);
      }
    } catch (_) { /* a closing window never breaks the others */ }
  }
  return true;
}

function _listenThemeA11y() {
  const nt = _w1NativeTheme();
  if (!nt || typeof nt.on !== 'function') return false;
  _a11yLastKey = _a11yKey(_readThemeA11y());
  if (_a11yListening) return true;
  _a11yListening = true;
  nt.on('updated', _onNativeThemeUpdated);
  return true;
}

// ── G-AMB: cover wells (DESIGN-1.6 §2.3; SP/design/glass/wells.py) ──────────

function _srgbToLinear(c) {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

// sRGB 0–255 → OKLab (Björn Ottosson's matrices, as wells.py).
function _oklab(r8, g8, b8) {
  const r = _srgbToLinear(r8);
  const g = _srgbToLinear(g8);
  const b = _srgbToLinear(b8);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    L: 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  };
}

/**
 * _coverWellsFromPixels(data, width, height, channels = 4) — pure. `data` is
 * 8-bit RGB or RGBA (not premultiplied), row-major. Pixels with alpha 0 are
 * skipped. → { wells: [{ h, c, share }] (≤2, ≥45° apart), candidates: [{ h,
 * c, share }] (wells first, then the next non-empty bins by weight; ≤8) }.
 * h is degrees (1 decimal), c OKLCH chroma (3 decimals), share the bin's part
 * of all chroma weight (2 decimals). Empty arrays when no pixel is colourful.
 */
function _coverWellsFromPixels(data, width, height, channels = 4) {
  const bins = new Array(24).fill(0);
  const members = Array.from({ length: 24 }, () => []);
  const n = width * height;
  for (let p = 0; p < n; p += 1) {
    const o = p * channels;
    if (channels === 4 && data[o + 3] === 0) continue;
    const { L, a, b } = _oklab(data[o], data[o + 1], data[o + 2]);
    const C = Math.hypot(a, b);
    if (C < 0.04 || L < 0.25 || L > 0.95) continue;
    const h = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
    const i = Math.min(23, Math.floor(h / 15));
    bins[i] += C;
    members[i].push([h, C]);
  }
  const total = bins.reduce((s, v) => s + v, 0);
  if (!(total > 0)) return { wells: [], candidates: [] };
  const order = bins.map((w, i) => i).sort((x, y) => bins[y] - bins[x]); // stable: ties keep hue order
  const picks = [];
  for (const i of order) {
    if (bins[i] === 0) break;
    if (picks.every((j) => Math.min(Math.abs(i - j), 24 - Math.abs(i - j)) >= 3)) picks.push(i);
    if (picks.length === 2) break;
  }
  const wellOf = (i) => {
    const list = members[i];
    const w = list.reduce((s, [, c]) => s + c, 0);
    const h = list.reduce((s, [hh, c]) => s + hh * c, 0) / w;
    const sorted = list.map(([, c]) => c).sort((x, y) => x - y);
    const c = sorted[Math.floor(sorted.length / 2)];
    return { h: Math.round(h * 10) / 10, c: Math.round(c * 1000) / 1000, share: Math.round((bins[i] / total) * 100) / 100 };
  };
  const wells = picks.map(wellOf);
  const rest = order.filter((i) => bins[i] > 0 && !picks.includes(i)).map(wellOf);
  return { wells, candidates: wells.concat(rest).slice(0, WAVE1_LIMITS.WELLS_CANDIDATES) };
}

/**
 * _decodePngRgba(buf) — pure. A minimal PNG reader for what nativeImage.toPNG()
 * writes: 8-bit, non-interlaced, colour type 6 (RGBA) or 2 (RGB). Anything else
 * is null (the caller answers 'undecodable', never a guess). → { data, width,
 * height, channels } with unfiltered, row-major bytes.
 */
function _decodePngRgba(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33) return null;
  const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i += 1) if (buf[i] !== SIG[i]) return null;
  let off = 8;
  let width = 0; let height = 0; let depth = 0; let ctype = -1; let interlace = 0;
  const idat = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('latin1', off + 4, off + 8);
    const start = off + 8;
    if (start + len > buf.length) return null;
    if (type === 'IHDR') {
      width = buf.readUInt32BE(start);
      height = buf.readUInt32BE(start + 4);
      depth = buf[start + 8];
      ctype = buf[start + 9];
      interlace = buf[start + 12];
    } else if (type === 'IDAT') {
      idat.push(buf.subarray(start, start + len));
    } else if (type === 'IEND') {
      break;
    }
    off = start + len + 4; // + CRC
  }
  if (depth !== 8 || interlace !== 0 || (ctype !== 6 && ctype !== 2)) return null;
  if (!(width > 0 && height > 0 && width <= 4096 && height <= 4096) || !idat.length) return null;
  let raw;
  try { raw = require('zlib').inflateSync(Buffer.concat(idat)); } catch (_) { return null; }
  const ch = ctype === 6 ? 4 : 3;
  const stride = width * ch;
  if (raw.length < height * (stride + 1)) return null;
  const out = Buffer.alloc(width * height * ch);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const cur = raw[src + x];
      const left = x >= ch ? out[dst + x - ch] : 0;
      const up = y > 0 ? out[dst - stride + x] : 0;
      const ul = y > 0 && x >= ch ? out[dst - stride + x - ch] : 0;
      let v;
      if (filter === 0) v = cur;
      else if (filter === 1) v = cur + left;
      else if (filter === 2) v = cur + up;
      else if (filter === 3) v = cur + ((left + up) >> 1);
      else if (filter === 4) {
        const pp = left + up - ul;
        const pa = Math.abs(pp - left); const pb = Math.abs(pp - up); const pc = Math.abs(pp - ul);
        v = cur + (pa <= pb && pa <= pc ? left : (pb <= pc ? up : ul));
      } else return null;
      out[dst + x] = v & 0xff;
    }
  }
  return { data: out, width, height, channels: ch };
}

// Decode a cached small cover to a 48×48 RGBA grid with Electron's own
// nativeImage (the decoder cover-protocol.js already uses; no new dependency),
// re-encoded as PNG so the byte order is fixed rather than platform-dependent.
function _decodeCoverPixels(file) {
  if (_w1Has('decodeCover')) return _w1Seams.decodeCover(file);
  let electron;
  try { electron = require('electron'); } catch (_) { return null; }
  const ni = electron && typeof electron === 'object' ? electron.nativeImage : null;
  if (!ni || typeof ni.createFromPath !== 'function') return null;
  const img = ni.createFromPath(file);
  if (!img || img.isEmpty()) return null;
  const small = img.resize({ width: WAVE1_LIMITS.WELLS_EDGE, height: WAVE1_LIMITS.WELLS_EDGE, quality: 'best' });
  return _decodePngRgba(small.toPNG());
}

function _releaseArtworkUrl(payloadJson) {
  // The same rule as discography-read-model _artworkUrl: the release's own
  // payload_json.artworkUrl, nothing inferred.
  try {
    const p = JSON.parse(payloadJson || '{}');
    return p && typeof p.artworkUrl === 'string' && p.artworkUrl ? p.artworkUrl : null;
  } catch (_) {
    return null;
  }
}

function _coverWellsForRelease(db, releaseId) {
  const row = db.prepare(`SELECT r.id, r.payload_json FROM releases r
      JOIN accounts a ON a.id = r.account_id
     WHERE r.id = ? AND a.archived_at IS NULL`).get(releaseId);
  if (!row) throw new Wave1Refusal('E_UNKNOWN_RELEASE', 'No such release in this workspace');
  const base = { ok: true, releaseId, key: null, wells: null, candidates: [], reason: null };
  const art = _releaseArtworkUrl(row.payload_json);
  if (!art) return { ...base, reason: 'no_artwork' };
  const key = coverProtocol.coverKey(art);
  if (_coverWellsCache.has(key)) return { ...base, key, ..._coverWellsCache.get(key) };
  const userDataDir = _w1UserDataDir();
  const file = userDataDir ? coverProtocol.resolveCoverFile(coverProtocol.coverUrlFor(key), userDataDir) : null;
  // Not cached yet: say so. A miss is never cached (the cover may arrive the
  // next time a screen paints it) and never fetched from here.
  if (!file) return { ...base, key, reason: 'no_cached_cover' };
  let px = null;
  try { px = _decodeCoverPixels(file.file); } catch (_) { px = null; }
  if (!px) {
    // Not cached either: the file may be half-written or replaced by the next
    // paint, so the next call decodes again (verifier minor, 2026-09-25).
    log.warn('[cover:wells] could not decode cached cover', key);
    return { ...base, key, wells: null, candidates: [], reason: 'undecodable' };
  }
  // Only a decoded result is cached: wells found, or a decoded cover with no
  // colourful pixel ('no_colour', a property of those same bytes).
  const r = _coverWellsFromPixels(px.data, px.width, px.height, px.channels);
  const found = r.wells.length ? { wells: r.wells, candidates: r.candidates, reason: null } : { wells: null, candidates: [], reason: 'no_colour' };
  _coverWellsCache.set(key, found);
  if (_coverWellsCache.size > WAVE1_LIMITS.WELLS_CACHE) _coverWellsCache.delete(_coverWellsCache.keys().next().value);
  return { ...base, key, ...found };
}

// ── posts:performance ───────────────────────────────────────────────────────

// Validate first (no database needed to refuse a malformed request).
function _w1PostsPerformanceOpts(opts) {
  const o = _w1Opts(opts, 'posts:performance');
  const postIds = o.postIds !== undefined && o.postIds !== null ? _w1PostIdList(o.postIds, 'postIds', WAVE1_LIMITS.POST_IDS) : null;
  let groups = null;
  if (o.groups !== undefined && o.groups !== null) {
    if (!Array.isArray(o.groups) || o.groups.length === 0 || o.groups.length > WAVE1_LIMITS.GROUPS) {
      throw _w1Invalid(`Invalid groups: expected 1–${WAVE1_LIMITS.GROUPS} groups`);
    }
    groups = o.groups.map((g) => _w1PostIdList(g, 'groups', WAVE1_LIMITS.GROUP_SIZE));
    if (groups.reduce((s, g) => s + g.length, 0) > WAVE1_LIMITS.GROUP_IDS) {
      throw _w1Invalid(`Invalid groups: at most ${WAVE1_LIMITS.GROUP_IDS} post ids in all`);
    }
  }
  if ((postIds || groups) && o.recent !== undefined && o.recent !== null) {
    throw _w1Invalid('Invalid recent: it applies only when no postIds or groups are given');
  }
  const platform = o.platform !== undefined && o.platform !== null ? _w1Platforms(o.platform) : null;
  const asOf = o.asOf !== undefined && o.asOf !== null ? _w1DayOrInstant(o.asOf, 'asOf') : null;
  const recent = postIds || groups ? null
    : (o.recent !== undefined && o.recent !== null
      ? _w1Int(o.recent, 'recent', 1, WAVE1_LIMITS.RECENT_MAX) : WAVE1_LIMITS.RECENT_DEFAULT);
  return { postIds, groups, recent, platform, asOf };
}

function _w1PostsPerformance(db, accountId, clean) {
  const { postIds, groups, recent, platform, asOf } = clean;
  const PP = require('./v2/read-models/presentation/post-performance');
  let ids;
  let requested = null;
  if (postIds || groups) {
    requested = [...new Set([...(postIds || []), ...(groups || []).flat()])];
    ids = requested;
  } else {
    const n = recent;
    const catalog = WAVE1_CATALOG_BASES.map(() => '?').join(',');
    const platSql = platform ? ` AND (lower(platform_key) IN (${platform.map(() => '?').join(',')})
        OR lower(base_platform) IN (${platform.map(() => '?').join(',')}))` : '';
    ids = db.prepare(`SELECT id FROM posts
       WHERE account_id = ? AND deleted_at IS NULL AND base_platform NOT IN (${catalog})${platSql}
       ORDER BY published_at DESC, id DESC LIMIT ?`)
      .all(accountId, ...WAVE1_CATALOG_BASES, ...(platform || []), ...(platform || []), n)
      .map((r) => r.id);
  }
  // Every explicitly requested id comes back judged or in `missing` with its
  // reason — never silently dropped (a streaming-catalog row such as Elias's
  // Spotify "post" 138 is a release, not a live upload).
  const missing = [];
  const missingReasons = [];
  const miss = (id, reason) => { missing.push(id); missingReasons.push({ postId: id, reason }); };
  if (requested) {
    const rows = new Map(db.prepare(`SELECT id, base_platform, deleted_at FROM posts WHERE account_id = ?
        AND id IN (${requested.map(() => '?').join(',')})`).all(accountId, ...requested).map((r) => [Number(r.id), r]));
    for (const id of requested) {
      const row = rows.get(id);
      if (!row) miss(id, 'not found for this artist');
      else if (row.deleted_at) miss(id, 'deleted');
      else if (!row.base_platform || WAVE1_CATALOG_BASES.includes(String(row.base_platform).toLowerCase())) miss(id, 'not a live upload');
    }
  }
  // An empty id list would mean "every upload" to the loader: answer here.
  const judged = ids.filter((id) => !missing.includes(id));
  const loaded = judged.length
    ? PP.loadPostPerformance(db, accountId, { postIds: judged, asOf, platform })
    : { ok: true, accountId, rule: PP.PERF_RULE, asOf, results: [] };
  const byId = new Map(loaded.results.map((r) => [Number(r.postId), r]));
  if (requested) {
    // A live upload the loader did not judge: only the platform filter does that.
    for (const id of judged) if (!byId.has(id)) miss(id, platform ? 'not on the requested platforms' : 'not judged');
  }
  return {
    ok: true,
    accountId,
    rule: loaded.rule,
    asOf: loaded.asOf,
    results: loaded.results,
    groups: groups ? groups.map((g) => PP.groupPerformance(g.map((id) => byId.get(id)).filter(Boolean))) : null,
    missing,
    missingReasons,
  };
}

// ── registration ────────────────────────────────────────────────────────────

// 1.9 F cross-data: the channels for the first-row read models. Each handler
// checks its input, refuses an unknown or removed artist, and passes the
// model's answer through unchanged. The word list the place models read is
// left to their own default. FAN_PLACES_ANSWER writes only place_name_answers
// (LOCAL_ONLY), so it is not a TRAVEL_WRITE_CHANNELS entry: a reader may answer.
const _XD_PLACE_KEY_RE = /^(city|country):/;
const XD_LIMITS = Object.freeze({ SPAN_DAYS: 120, PLACE_KEY: 200, EVENT_ID: 80, NAME: 80, DAYS_MAX: 3650 });

function _xdLive(accountId) {
  _w1AccountShape(accountId);
  const db = _w1RequireDb();
  _w1LiveAccount(db, accountId);
  return db;
}

function _registerCrossDataReadHandlers() {
  ipcMain.handle(CHANNELS.V2.WHAT_ELSE_LOAD, _w1Wrap(CHANNELS.V2.WHAT_ELSE_LOAD, (accountId, opts) => {
    _w1AccountShape(accountId);
    const o = _w1Opts(opts, 'v2:whatElse:load');
    const from = _w1Day(o.from, 'from');
    const to = _w1Day(o.to, 'to');
    const span = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000;
    if (span < 0) throw _w1Invalid('Invalid range: from is after to');
    if (span > XD_LIMITS.SPAN_DAYS) throw _w1Invalid(`Invalid range: at most ${XD_LIMITS.SPAN_DAYS} days`);
    let seriesKey = null;
    if (o.seriesKey !== undefined && o.seriesKey !== null) {
      if (typeof o.seriesKey !== 'string' || !o.seriesKey || o.seriesKey.length > 200) throw _w1Invalid('Invalid seriesKey');
      seriesKey = o.seriesKey;
    }
    const db = _xdLive(accountId);
    const { loadWhatElse } = require('./v2/read-models/what-else-read-model');
    return loadWhatElse(db, { accountId, from, to, seriesKey, now: _w1Now() });
  }));

  ipcMain.handle(CHANNELS.V2.PLACES_LIST, _w1Wrap(CHANNELS.V2.PLACES_LIST, (accountId) => {
    const db = _xdLive(accountId);
    const { listPlaces } = require('./v2/read-models/places-read-model');
    return listPlaces(db, { accountId });
  }));

  ipcMain.handle(CHANNELS.V2.PLACES_LOAD, _w1Wrap(CHANNELS.V2.PLACES_LOAD, (accountId, placeKey) => {
    _w1AccountShape(accountId);
    if (typeof placeKey !== 'string' || placeKey.length > XD_LIMITS.PLACE_KEY || !_XD_PLACE_KEY_RE.test(placeKey)) {
      throw _w1Invalid('Invalid placeKey: expected city:… or country:…');
    }
    const db = _xdLive(accountId);
    const { loadPlace } = require('./v2/read-models/places-read-model');
    return loadPlace(db, { accountId, placeKey, now: _w1Now() });
  }));

  ipcMain.handle(CHANNELS.V2.SHOW_ECHO_LOAD, _w1Wrap(CHANNELS.V2.SHOW_ECHO_LOAD, (accountId, eventId) => {
    _w1AccountShape(accountId);
    if (typeof eventId !== 'string' || !eventId || eventId.length > XD_LIMITS.EVENT_ID) throw _w1Invalid('Invalid eventId');
    const db = _xdLive(accountId);
    const { loadShowEcho } = require('./v2/read-models/show-echo-read-model');
    return loadShowEcho(db, { accountId, eventId, now: _w1Now() });
  }));

  ipcMain.handle(CHANNELS.V2.SHOW_ECHO_NEXT_UP, _w1Wrap(CHANNELS.V2.SHOW_ECHO_NEXT_UP, (accountId) => {
    const db = _xdLive(accountId);
    const { nextUpStanding } = require('./v2/read-models/show-echo-read-model');
    return nextUpStanding(db, { accountId, now: _w1Now() });
  }));

  ipcMain.handle(CHANNELS.V2.FAN_PLACES_LOAD, _w1Wrap(CHANNELS.V2.FAN_PLACES_LOAD, (accountId, opts) => {
    _w1AccountShape(accountId);
    const o = _w1Opts(opts, 'v2:fanPlaces:load');
    const days = o.days !== undefined && o.days !== null ? _w1Int(o.days, 'days', 1, XD_LIMITS.DAYS_MAX) : null;
    const db = _xdLive(accountId);
    const { loadFanPlaces } = require('./v2/read-models/fan-places-read-model');
    return loadFanPlaces(db, { accountId, days, now: _w1Now() });
  }));

  ipcMain.handle(CHANNELS.V2.FAN_PLACES_ANSWER, _w1Wrap(CHANNELS.V2.FAN_PLACES_ANSWER, (accountId, payload) => {
    _w1AccountShape(accountId);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw _w1Invalid('Invalid answer');
    const { name, answer, placeKey } = payload;
    if (typeof name !== 'string' || !name.trim() || name.length > XD_LIMITS.NAME) throw _w1Invalid(`Invalid name: 1–${XD_LIMITS.NAME} characters`);
    if (answer !== null && answer !== 'place' && answer !== 'not-place') throw _w1Invalid("Invalid answer: expected 'place', 'not-place' or null");
    let key;
    if (answer === 'place') {
      if (typeof placeKey !== 'string' || placeKey.length > XD_LIMITS.PLACE_KEY || !_XD_PLACE_KEY_RE.test(placeKey)) {
        throw _w1Invalid('Invalid placeKey: a place answer names city:… or country:…');
      }
      key = placeKey;
    }
    const db = _xdLive(accountId);
    const { answerPlaceName } = require('./v2/write-models/place-answers');
    try {
      return answerPlaceName({ accountId, name, answer, placeKey: key }, { db, now: _w1Now() });
    } catch (err) {
      // The model's own check (a name with no letters folds to nothing).
      if (err && err.code === 'invalid') throw _w1Invalid(err.message);
      throw err;
    }
  }));

  ipcMain.handle(CHANNELS.V2.COMMENTS_VIEW_LOAD, _w1Wrap(CHANNELS.V2.COMMENTS_VIEW_LOAD, (accountId) => {
    const db = _xdLive(accountId);
    const { loadCommentsView } = require('./v2/read-models/comments-view-read-model');
    return loadCommentsView(db, { accountId, now: _w1Now() });
  }));

  ipcMain.handle(CHANNELS.V2.ACCOUNT_WINDOW_STATS_LOAD, _w1Wrap(CHANNELS.V2.ACCOUNT_WINDOW_STATS_LOAD, (accountId, opts) => {
    _w1AccountShape(accountId);
    const o = _w1Opts(opts, 'v2:accountWindowStats:load');
    const clean = {};
    if (o.platformKey !== undefined && o.platformKey !== null) {
      if (typeof o.platformKey !== 'string' || !_W1_PLATFORM_RE.test(o.platformKey)) throw _w1Invalid('Invalid platform key');
      clean.platformKey = o.platformKey;
    }
    if (o.history !== undefined && o.history !== null) clean.history = _w1Bool(o.history, 'history');
    const db = _xdLive(accountId);
    const { loadAccountWindowStats } = require('./v2/read-models/account-window-stats-read-model');
    return loadAccountWindowStats(db, { accountId, ...clean });
  }));

  ipcMain.handle(CHANNELS.V2.AGE_GENDER_LOAD, _w1Wrap(CHANNELS.V2.AGE_GENDER_LOAD, (accountId) => {
    const db = _xdLive(accountId);
    const { loadAgeGender } = require('./v2/read-models/age-gender-read-model');
    return loadAgeGender(db, { accountId });
  }));
}

function _registerWave1ReadHandlers() {
  ipcMain.handle(CHANNELS.BRIEFING.WEEKLY, _w1Wrap(CHANNELS.BRIEFING.WEEKLY, (accountId, opts) => {
    _w1AccountShape(accountId);
    const o = _w1Opts(opts, 'briefing:weekly');
    const clean = {};
    if (o.lastSeen !== undefined && o.lastSeen !== null) clean.lastSeen = _w1DayOrInstant(o.lastSeen, 'lastSeen');
    if (o.role !== undefined && o.role !== null) {
      if (o.role !== 'writer' && o.role !== 'reader') throw _w1Invalid("Invalid role: expected 'writer' or 'reader'");
      clean.role = o.role;
    }
    const db = _w1RequireDb();
    _w1LiveAccount(db, accountId);
    const { loadWeeklyBrief } = require('./v2/read-models/weekly-brief-read-model');
    return loadWeeklyBrief(db, { accountId, now: _w1Now(), ...clean });
  }));

  // 1.9 E Task 8: one since-last-time answer every screen can ask for. Read-only:
  // opens no window and starts no capture. opts = { since? } (a day or an
  // instant, validated as briefing:weekly validates lastSeen).
  ipcMain.handle(CHANNELS.V2.SINCE_LAST_LOAD, _w1Wrap(CHANNELS.V2.SINCE_LAST_LOAD, (accountId, opts) => {
    _w1AccountShape(accountId);
    const o = _w1Opts(opts, 'v2:sinceLast:load');
    const since = o.since !== undefined && o.since !== null ? _w1DayOrInstant(o.since, 'since') : null;
    const db = _w1RequireDb();
    _w1LiveAccount(db, accountId);
    const { loadSinceLast } = require('./v2/read-models/since-last-read-model');
    return loadSinceLast(db, { accountId, since, now: _w1Now() });
  }));

  ipcMain.handle(CHANNELS.COLLECTION.STATUS, _w1Wrap(CHANNELS.COLLECTION.STATUS, (accountId, opts) => {
    const id = _w1AccountOrAll(accountId);
    const clean = _w1CollectionOpts(opts, 'collection:status');
    const db = _w1RequireDb();
    if (id) _w1LiveAccount(db, id);
    const { loadCollectorStatus } = require('./v2/read-models/presentation/collection/collector-status');
    return loadCollectorStatus({ db, now: _w1Now(), accountId: id, settings: _w1ScheduleSettings(), ...clean });
  }));

  ipcMain.handle(CHANNELS.COLLECTION.QUEUE, _w1Wrap(CHANNELS.COLLECTION.QUEUE, (accountId, opts) => {
    const id = _w1AccountOrAll(accountId);
    const clean = _w1CollectionOpts(opts, 'collection:queue');
    const db = _w1RequireDb();
    if (id) _w1LiveAccount(db, id);
    const { loadCaptureQueue } = require('./v2/read-models/presentation/collection/capture-queue');
    return loadCaptureQueue({ db, now: _w1Now(), accountId: id, settings: _w1ScheduleSettings(), ...clean });
  }));

  ipcMain.handle(CHANNELS.COLLECTION.COVERAGE, _w1Wrap(CHANNELS.COLLECTION.COVERAGE, (accountId, opts) => {
    const id = _w1AccountOrAll(accountId);
    const o = _w1Opts(opts, 'collection:coverage');
    const clean = {};
    const hasWeeks = o.weeks !== undefined && o.weeks !== null;
    const hasWidth = o.width !== undefined && o.width !== null;
    if (hasWeeks && hasWidth) throw _w1Invalid('Invalid collection:coverage options: pass weeks or width, not both');
    if (hasWeeks) clean.weeks = _w1Int(o.weeks, 'weeks', 1, WAVE1_LIMITS.COVERAGE_WEEKS);
    if (hasWidth) clean.width = _w1Int(o.width, 'width', WAVE1_LIMITS.WIDTH_MIN, WAVE1_LIMITS.WIDTH_MAX);
    const db = _w1RequireDb();
    if (id) _w1LiveAccount(db, id);
    const { loadCoverageMap } = require('./v2/read-models/presentation/collection/coverage-map');
    return loadCoverageMap({ db, now: _w1Now(), accountId: id, ...clean });
  }));

  ipcMain.handle(CHANNELS.COLLECTION.LEDGER, _w1Wrap(CHANNELS.COLLECTION.LEDGER, (accountId, opts) => {
    const id = _w1AccountOrAll(accountId);
    const o = _w1Opts(opts, 'collection:ledger');
    const clean = {};
    if (o.weeks !== undefined && o.weeks !== null) clean.weeks = _w1Int(o.weeks, 'weeks', 1, WAVE1_LIMITS.LEDGER_WEEKS);
    if (o.from !== undefined && o.from !== null) clean.from = _w1Day(o.from, 'from');
    if (o.to !== undefined && o.to !== null) clean.to = _w1Day(o.to, 'to');
    // `to` is at most today (the Central day on main's clock). A renderer whose
    // own day has already turned (one day ahead) is clamped to today; a later
    // day is refused: a window that has not happened is never read as quiet.
    const today = _w1Today();
    if (clean.to && clean.to > today) {
      const ahead = (Date.parse(`${clean.to}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000;
      if (ahead > 1) throw _w1Invalid('Invalid to: after today');
      clean.to = today;
    }
    if (clean.from) {
      const end = clean.to || today;
      const span = (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${clean.from}T00:00:00Z`)) / 86400000;
      if (span < 0) throw _w1Invalid('Invalid collection:ledger window: from is after to');
      if (span > WAVE1_LIMITS.LEDGER_SPAN_DAYS) throw _w1Invalid(`Invalid collection:ledger window: at most ${WAVE1_LIMITS.LEDGER_SPAN_DAYS} days`);
    }
    const db = _w1RequireDb();
    if (id) _w1LiveAccount(db, id);
    const { loadRunLedger } = require('./v2/read-models/presentation/collection/run-ledger');
    return loadRunLedger({ db, now: _w1Now(), accountId: id, ...clean });
  }));

  ipcMain.handle(CHANNELS.COLLECTION.SCHEDULE, _w1Wrap(CHANNELS.COLLECTION.SCHEDULE, (accountId) => {
    const id = _w1AccountOrAll(accountId);
    const db = _w1RequireDb();
    if (id) _w1LiveAccount(db, id);
    const userDataDir = _w1UserDataDir();
    const { loadScheduleTruth } = require('./v2/read-models/presentation/collection/schedule-truth');
    return loadScheduleTruth({
      db,
      now: _w1Now(),
      accountId: id,
      settings: _w1ScheduleSettings(),
      schedulerStatePath: userDataDir ? path.join(userDataDir, 'scheduler-state.json') : null,
    });
  }));

  ipcMain.handle(CHANNELS.POSTS.PERFORMANCE, _w1Wrap(CHANNELS.POSTS.PERFORMANCE, (accountId, opts) => {
    _w1AccountShape(accountId);
    const clean = _w1PostsPerformanceOpts(opts);
    const db = _w1RequireDb();
    _w1LiveAccount(db, accountId);
    return _w1PostsPerformance(db, accountId, clean);
  }));

  ipcMain.handle(CHANNELS.THEME.A11Y, _w1Wrap(CHANNELS.THEME.A11Y, () => _readThemeA11y()));
  _listenThemeA11y();

  ipcMain.handle(CHANNELS.COVER.WELLS, _w1Wrap(CHANNELS.COVER.WELLS, (releaseId) => {
    let id;
    try {
      id = validateReleaseId(releaseId);
    } catch (err) {
      throw _w1Invalid(err.message);
    }
    return _coverWellsForRelease(_w1RequireDb(), id);
  }));
}

// 1.7 M4 — lazily-built singleton for open-at-login / stay-awake. Built on
// first use so module load never touches Electron's powerSaveBlocker.
let _appPresence = null;
function getAppPresence() {
  if (!_appPresence) {
    const { createAppPresence } = require('./app-presence');
    let powerSaveBlocker = null;
    try { powerSaveBlocker = require('electron').powerSaveBlocker; } catch (_) { powerSaveBlocker = null; }
    _appPresence = createAppPresence({
      app,
      powerSaveBlocker: powerSaveBlocker || { start: () => { throw new Error('powerSaveBlocker unavailable'); }, stop: () => {} },
      readSettings: () => store.loadSettings(),
      patchSettings: (patch) => store.savePartialSettings(patch, {}),
      log,
    });
  }
  return _appPresence;
}

function registerIpcHandlers() {
  // Capture the renderer URL at registration time so validateSender can enforce
  // an exact-match check against this path, blocking spoofing via other file://
  // paths that might be loaded in child windows. The replace normalizes Windows
  // backslashes before passing into the URL constructor.
  const rendererUrl = new URL(
    'file://' + path.join(__dirname, '..', 'renderer', 'index.html').replace(/\\/g, '/')
  ).href;
  setRendererUrl(rendererUrl);

  // App info
  ipcMain.handle(CHANNELS.APP.VERSION, (event) => { validateSender(event); return app.getVersion(); });
  // F-01 (runtime identity): the About panel names WHICH build is running —
  // version, short git SHA, design generation, packaged flag. A sibling of
  // APP.VERSION rather than a widening of it, so every existing caller of
  // app:version keeps receiving the same primitive semver string.
  // `shortSha` is null (never a fabricated string) when the checkout has no
  // .git or git is unavailable; the renderer renders its typed-absent state.
  ipcMain.handle(CHANNELS.APP.BUILD_IDENTITY, (event) => {
    validateSender(event);
    return {
      version: app.getVersion(),
      shortSha: runtimeIdentity.readShortSha(path.join(__dirname, '..')),
      generation: runtimeIdentity.DESIGN_GENERATION,
      packaged: app.isPackaged === true,
      // F-01 · the fresh-profile notice, carried on a payload the renderer
      // already asks for at boot rather than on a channel of its own. Null in
      // every packaged build and in every launch after the first (see
      // runtime-identity.legacyProfileNotice), so this is almost always null
      // and is never a per-session prompt.
      legacyProfileNotice: (() => {
        try { return require('./main').getLegacyProfileNotice() || null; } catch (_) { return null; }
      })(),
      // 154-1 corrected 2026-08-31: automated scraping has moved to the
      // scraper app, but owner-driven For-Artists capture remains a desktop
      // capability. Keep the two facts distinct so renderer controls cannot
      // accidentally use the automation switch to hide the capture window.
      automatedScrapingEnabled: collectionSwitch.isCollectionEnabled(),
      // 1.8.4 collector mode: where that answer comes from — 'env' (developer
      // override), 'setting' (this Mac is switched to collector) or 'off'.
      collectionSource: collectionSwitch.collectionSource(),
      manualCaptureWindowAvailable: true,
    };
  });
  // 1.7 M4 — "keep this Mac running": open at login + stay awake. The logic
  // (including the dev-build refusal) lives in app-presence.js so it is unit
  // tested without Electron; these handlers only validate the sender.
  ipcMain.handle(CHANNELS.APP.LOGIN_ITEM_GET, (event) => { validateSender(event); return getAppPresence().getLoginItem(); });
  ipcMain.handle(CHANNELS.APP.LOGIN_ITEM_SET, (event, on) => { validateSender(event); return getAppPresence().setLoginItem(on); });
  ipcMain.handle(CHANNELS.APP.KEEP_AWAKE_GET, (event) => { validateSender(event); return getAppPresence().getKeepAwake(); });
  ipcMain.handle(CHANNELS.APP.KEEP_AWAKE_SET, (event, on) => { validateSender(event); return getAppPresence().setKeepAwake(on); });
  // Release 18: restart to apply a launch-time setting (settings.teamCapture is
  // read once per launch). The reply goes out first; then app.relaunch() marks
  // the restart and app.quit() runs the normal before-quit cleanup (team lease
  // release, scrapers, SQLite close) rather than app.exit()'s hard stop.
  ipcMain.handle(CHANNELS.APP.RELAUNCH, (event) => {
    validateSender(event);
    setTimeout(() => {
      try { app.relaunch(); app.quit(); } catch (err) { log.warn('[app] relaunch failed:', err && err.message); }
    }, 150);
    return { ok: true, relaunching: true };
  });
  // "What's new" — the BUNDLED release notes (config/changelog.json, shipped by
  // build.files' `config/**/*` pattern). Read-only and first-party: the renderer
  // never writes it and nothing user-supplied reaches it. Narrowed field-by-field
  // here rather than passed through verbatim, so a hand-edited file cannot widen
  // the payload the modal renders. An unreadable or malformed file yields
  // `{ entries: [] }` — a missing changelog must never be able to break boot.
  ipcMain.handle(CHANNELS.APP.CHANGELOG, (event) => {
    validateSender(event);
    try {
      const raw = fs.readFileSync(path.join(__dirname, '..', 'config', 'changelog.json'), 'utf8');
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed && parsed.entries) ? parsed.entries : [];
      const entries = [];
      for (const e of list) {
        if (!e || typeof e !== 'object' || typeof e.version !== 'string' || !e.version) continue;
        entries.push({
          version: e.version,
          date: typeof e.date === 'string' && e.date ? e.date : null,
          notes: (Array.isArray(e.notes) ? e.notes : [])
            .filter((n) => typeof n === 'string' && n.trim().length > 0),
        });
      }
      return { entries };
    } catch (_) {
      return { entries: [] };
    }
  });
  ipcMain.handle(CHANNELS.APP.CHECK_UPDATE, (event) => {
    validateSender(event);
    const { triggerUpdateCheck } = require('./main');
    return triggerUpdateCheck().catch(() => null);
  });
  ipcMain.handle(CHANNELS.APP.INSTALL_UPDATE, (event) => {
    validateSender(event);
    const { installUpdateNow } = require('./main');
    const res = installUpdateNow() || {};
    // Narrow the payload explicitly. The install gate's refusals carry a
    // `detail` field with local paths and codesign output for the log only —
    // whitelisting the renderer-visible fields here keeps that from drifting
    // across the IPC boundary as the gate grows.
    return {
      ok: res.ok === true,
      mode: res.mode || null,
      ...(res.error ? { error: String(res.error) } : {}),
      ...(res.code ? { code: String(res.code) } : {}),
      ...(res.version ? { version: String(res.version) } : {}),
      ...(res.alreadyScheduled ? { alreadyScheduled: true } : {}),
      ...(res.platform ? { platform: String(res.platform) } : {}),
    };
  });
  ipcMain.handle(CHANNELS.APP.UPDATER_STATUS, (event) => {
    validateSender(event);
    const { getUpdaterStatusSnapshot } = require('./main');
    return getUpdaterStatusSnapshot();
  });
  ipcMain.handle(CHANNELS.APP.SAVE_UPDATE_TOKEN, async (event, raw) => {
    validateSender(event);
    if (!raw || typeof raw !== 'string' || !raw.trim()) {
      return { success: false, error: 'Token must be a non-empty string.' };
    }
    // fix16 w-ipc: people paste the header form ("token ghp_…", "Bearer …").
    // Strip one leading scheme word; a token never contains whitespace.
    const token = raw.trim().replace(/^(?:token|bearer)\s+/i, '');
    if (!token || /\s/.test(token)) {
      return { success: false, error: 'Token must be a single word with no spaces.' };
    }
    if (token.length > 2000) {
      return { success: false, error: 'Token is too long (2000 chars max).' };
    }
    try {
      const secretStore = require('./store/secret-store');
      await secretStore.setEntry('appkeys', 'updateToken', { secret: token });
      const { _invalidateUpdaterAuth } = require('./main');
      if (typeof _invalidateUpdaterAuth === 'function') _invalidateUpdaterAuth();
      return { success: true };
    } catch (err) {
      return { success: false, error: (err && err.message) || 'Could not save token.' };
    }
  });
  ipcMain.handle(CHANNELS.APP.CLEAR_UPDATE_TOKEN, async (event) => {
    validateSender(event);
    try {
      const secretStore = require('./store/secret-store');
      await secretStore.deleteEntry('appkeys', 'updateToken');
      const { _invalidateUpdaterAuth } = require('./main');
      if (typeof _invalidateUpdaterAuth === 'function') _invalidateUpdaterAuth();
      return { success: true };
    } catch (err) {
      return { success: false, error: (err && err.message) || 'Could not clear token.' };
    }
  });
  // SETTINGS.LOAD removed — returned unredacted secrets, zero legit renderer consumers
  // Settings — safe version for renderer (secrets redacted)
  ipcMain.handle(CHANNELS.SETTINGS.LOAD_SAFE, (event) => {
    validateSender(event);
    return redactSettingsForRenderer(store.loadSettings());
  });
  // Corrupt-file warnings (surfaced when loadSettings/loadAccounts detects a parse failure)
  ipcMain.handle(CHANNELS.STORE.GET_CORRUPT_WARNINGS, (event) => {
    validateSender(event);
    return store.peekCorruptWarnings();
  });
  ipcMain.handle(CHANNELS.STORE.ACKNOWLEDGE_CORRUPT, (event, filePath) => {
    validateSender(event);
    if (typeof filePath !== 'string') throw new Error('Invalid filePath');
    // Only a path the store actually flagged as corrupt may be acknowledged —
    // otherwise a renderer could unblock writes to an arbitrary file. (DEEP-036)
    const warned = store.peekCorruptWarnings();
    const known = Array.isArray(warned) && warned.some((w) => w && w.filePath === filePath);
    if (!known) return { ok: false, error: 'Unknown corrupt file' };
    store.acknowledgeCorruptFile(filePath);
    return { ok: true };
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Settings › Data & storage — on-disk census + on-demand backup retention.
  //
  // Both are strictly on demand. The census walks the whole userData tree
  // (12 GB on the owner's machine) and must never be reachable from the boot
  // path or from a first-paint read.
  // ───────────────────────────────────────────────────────────────────────────

  // storage:census — honest per-category breakdown of the CURRENT userData dir.
  // Read-only: it never creates, moves, or deletes anything. The directory is
  // resolved here, in main; the renderer cannot point it at another path.
  // INSIGHTS — statistical (NON-LLM) anomaly detection. Was `ai:get-anomalies`
  // until the 2026-08-31 LLM removal; the computation never involved a language
  // model (z-score / percent-change / follower-provenance regression over the
  // account's own snapshot history), so it survived and was renamed out of the
  // `ai:` namespace. See electron/insights/anomaly-detection.js.
  //
  // W2 (scraping-alert-drop toggle): when scrapingAlertDrop is explicitly false,
  // suppress all anomaly cards by returning an empty array immediately. This
  // keeps detectAnomalies pure and untouched. Default (undefined/true) = ON.
  ipcMain.handle(CHANNELS.INSIGHTS.GET_ANOMALIES, async (event, accountId) => {
    validateSender(event);
    validateAccountId(accountId);
    try {
      const settings = store.loadSettings();
      if (settings.scrapingAlertDrop === false) return [];

      const anomalyDetection = require('./insights/anomaly-detection');
      const { latestData, historyByPlatform } = anomalyDetection.loadAccountData(accountId);
      return anomalyDetection.detectAnomalies(latestData, historyByPlatform);
    } catch (err) {
      log.error('insights:get-anomalies error:', err.message);
      return [];
    }
  });

  // ─── STATUS — "Is everything working?" (1.6 B5) ──────────────────────────────
  // One read (machine-form rows; electron/status-service.js → the pure read
  // model) and two explicit actions. Validated here; the service never throws.
  ipcMain.handle(CHANNELS.STATUS.LOAD, async (event, opts) => {
    validateSender(event);
    let role = 'writer';
    let light = false;
    if (opts !== undefined && opts !== null) {
      if (typeof opts !== 'object' || Array.isArray(opts)) return { error: 'Invalid status options' };
      if (opts.role !== undefined && opts.role !== 'writer' && opts.role !== 'reader') return { error: 'Invalid role' };
      if (opts.light !== undefined && typeof opts.light !== 'boolean') return { error: 'Invalid light flag' };
      if (opts.role) role = opts.role;
      light = opts.light === true;
    }
    try {
      const res = await require('./status-service').getStatusService().loadStatus({ role, light });
      if (_dbBootFailureState && res && typeof res === 'object' && !Array.isArray(res)) return { ...res, dbReadOnly: { ..._dbBootFailureState } };
      return res;
    } catch (err) {
      log.error('[status] status:load failed:', err.message);
      return { error: 'Could not read the status of this Mac.' };
    }
  });
  ipcMain.handle(CHANNELS.STATUS.BACKUP_NOW, async (event) => {
    validateSender(event);
    return require('./status-service').getStatusService().backupNow();
  });
  ipcMain.handle(CHANNELS.STATUS.SHOW_STORAGE, async (event) => {
    validateSender(event);
    return require('./status-service').getStatusService().showStorage();
  });

  // ─── BACKUP — the Backups sheet (1.6 B5, owner 2026-09-30) ──────────────────
  ipcMain.handle(CHANNELS.BACKUP.LIST, async (event) => {
    validateSender(event);
    try {
      return require('./backup-service').getBackupService().list();
    } catch (err) {
      log.error('[backup] backup:list failed:', err.message);
      return { ok: false, error: 'The backups could not be read.' };
    }
  });
  ipcMain.handle(CHANNELS.BACKUP.RESTORE, async (event, opts) => {
    validateSender(event);
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) return { ok: false, code: 'invalid', error: 'Invalid restore request' };
    if (typeof opts.name !== 'string' || !opts.name || opts.name.length > 200) return { ok: false, code: 'invalid-name', error: 'That backup could not be found.' };
    if (opts.confirm !== true) return { ok: false, code: 'not-confirmed', error: 'Restore was not confirmed.' };
    // The name is re-validated inside the service against the backups folder
    // itself (bare filename, no traversal, regular file, not a symlink).
    try {
      return await require('./backup-service').getBackupService().restore(
        { name: opts.name, confirm: true },
        {
          // Same order as a workspace import: flush local storage, then relaunch.
          scheduleRelaunch: () => require('./workspace-transfer').scheduleImportRelaunch({
            flush: () => { if (event.sender && event.sender.session) event.sender.session.flushStorageData(); },
            relaunch: () => { app.relaunch(); app.exit(0); },
            onError: (stage, err) => log.warn(`[backup] restore ${stage} failed:`, err && err.message),
          }),
        },
      );
    } catch (err) {
      log.error('[backup] backup:restore failed:', err.message);
      return { ok: false, code: 'restore-failed', error: 'The restore did not finish.' };
    }
  });

  // ─── DIAGNOSTICS — Status › Diagnostics · Export… (1.6 B5) ──────────────────
  // Preview first, then the save dialog; electron/diagnostics-export.js redacts
  // and refuses to write anything secret-shaped. Sync heads come from the
  // edition host's status() (read-only).
  const _diagnostics = () => require('./diagnostics-export').createDiagnosticsExport({
    syncStatus: () => _getEditionSyncHost().status(),
  });
  ipcMain.handle(CHANNELS.DIAGNOSTICS.PREVIEW, async (event) => {
    validateSender(event);
    try {
      return _diagnostics().preview();
    } catch (err) {
      log.error('[diagnostics] preview failed:', err.message);
      return { ok: false, code: 'collect-failed' };
    }
  });
  ipcMain.handle(CHANNELS.DIAGNOSTICS.EXPORT, async (event) => {
    validateSender(event);
    try {
      const svc = _diagnostics();
      const p = svc.preview();
      if (!p || p.ok !== true) return { ok: false, code: 'collect-failed' };
      let defaultPath = p.fileName;
      try { defaultPath = path.join(app.getPath('downloads'), p.fileName); } catch (_) { /* name only */ }
      const win = BrowserWindow.fromWebContents(event.sender);
      const { filePath, canceled } = await _showSaveDialogVisible(win, {
        title: 'Export diagnostics',
        defaultPath,
        filters: [{ name: 'Zip archive', extensions: ['zip'] }],
      });
      if (canceled || !filePath) return { ok: false, canceled: true };
      return await svc.writeZip(/\.zip$/i.test(filePath) ? filePath : `${filePath}.zip`);
    } catch (err) {
      log.error('[diagnostics] export failed:', err.message);
      return { ok: false, code: 'write-failed' };
    }
  });

  // ─── CLEANUP — Status › Storage (1.6 B5) ────────────────────────────────────
  // Every role (per-Mac housekeeping). Only a plan id and category keys come in.
  ipcMain.handle(CHANNELS.CLEANUP.SCAN, async (event, opts) => {
    validateSender(event);
    const cleanup = require('./storage-cleanup');
    const v = cleanup.validateScanRequest(opts);
    if (!v.ok) return v;
    try {
      return await cleanup.getStorageCleanup().scan(v.opts);
    } catch (err) {
      log.error('[storage-cleanup] scan failed:', err.message);
      return { ok: false, code: 'scan-failed' };
    }
  });
  ipcMain.handle(CHANNELS.CLEANUP.RUN, async (event, opts) => {
    validateSender(event);
    const cleanup = require('./storage-cleanup');
    const v = cleanup.validateRunRequest(opts);
    if (!v.ok) return v;
    try {
      return await cleanup.getStorageCleanup().run(v.opts);
    } catch (err) {
      log.error('[storage-cleanup] run failed:', err.message);
      return { ok: false, code: 'run-failed' };
    }
  });

  ipcMain.handle(CHANNELS.STORAGE.CENSUS, (event, opts) => {
    validateSender(event);
    let clean;
    try {
      clean = validateStorageCensusOpts(opts);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { buildStorageCensus } = require('./v2/storage/census');
      // The live DB path, when a database is open, so the .sqlite file and its
      // -wal/-shm sidecars are attributed to the database category instead of
      // being reported as loose files the owner left lying around.
      //
      // A THROWN failure here is not survivable: walking with dbPath:null would
      // attribute the live database.sqlite (and its -wal/-shm sidecars) to
      // `other`, i.e. report the app's own open database as a loose file the
      // app disowns — the exact opposite of an honest inventory. Fail loudly
      // instead. getDatabasePath() legitimately RETURNING null (no database
      // open at all) is a different, honest state and still walks.
      let dbPath = null;
      try {
        const { getDatabasePath } = require('./v2/db');
        dbPath = getDatabasePath();
      } catch (err) {
        log.error('[storage] storage:census could not resolve the database path:', err.message);
        return { error: err.message };
      }

      return buildStorageCensus({
        userDataPath: app.getPath('userData'),
        dbPath,
        includeOther: clean.includeOther,
      });
    } catch (err) {
      log.error('[storage] storage:census failed:', err.message);
      return { error: err.message };
    }
  });

  // storage:pruneBackups — run the EXISTING pre-migration retention on demand.
  //
  // This delegates to backup.js's own retention seam; it defines no policy of
  // its own. Every guard that protects the migration-time pass therefore
  // applies unchanged here: only <stamp>-pre-migration.sqlite names are
  // candidates, symlinks and non-regular files are skipped, a snapshot that
  // fails the SQLite header check is left in place, and the newest
  // MAX_PRE_MIGRATION_BACKUPS are kept.
  //
  // Backups are the ONLY prunable category. models/, playwright-browsers/ and
  // Partitions/ are legitimately large and are reported, never managed — and
  // the owner's own loose *.bak files are structurally out of reach of the
  // filename pattern above.
  ipcMain.handle(CHANNELS.STORAGE.PRUNE_BACKUPS, (event, opts) => {
    validateSender(event);
    try {
      validateStoragePruneOpts(opts);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const {
        _applyPreMigrationRetention,
        MAX_PRE_MIGRATION_BACKUPS,
      } = require('./v2/db/backup');
      const { getDatabasePath } = require('./v2/db');
      const dbPath = getDatabasePath();
      if (!dbPath) return { error: 'Database unavailable' };
      const backupDir = path.join(path.dirname(dbPath), 'backups');
      if (!fs.existsSync(backupDir)) {
        return { ok: true, scanned: 0, kept: 0, deleted: 0, failed: 0, invalid: 0, skipped: 0 };
      }
      // No justWrittenPath: this pass is not paired with a fresh backup, so
      // there is no snapshot to anchor on. backup.js compensates by exempting
      // the mtime-newest candidate in that case, so a backwards clock step
      // (DST fall-back, NTP step) cannot make this manual prune delete the
      // snapshot that is actually the newest on disk.
      const summary = _applyPreMigrationRetention(backupDir, MAX_PRE_MIGRATION_BACKUPS, null);
      return { ok: true, ...summary };
    } catch (err) {
      log.error('[storage] storage:pruneBackups failed:', err.message);
      return { error: err.message };
    }
  });

  // storage:trimPreview / storage:trimRun — the manual trim of the run log
  // (1.9 D16). The policy lives in v2/write-models/retention.js; these only
  // pass `olderThanDays` (and, for the run, the preview's own `cutoff`,
  // `expected` and `digest`) through, never a clock or anything else from the renderer, and
  // turn a refusal into { error, code }.
  function _trimRefusal(res) {
    if (res === null) return { error: 'The database is not open.', code: 'no-db' };
    if (res && res.ok === false && res.code === 'invalid-days') {
      return { error: 'Choose a whole number of days, 30 or more.', code: 'invalid-days' };
    }
    return null;
  }
  function _trimOpts(opts, { withPreview = false } = {}) {
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) return null;
    if (!withPreview) return { olderThanDays: opts.olderThanDays };
    const e = opts.expected;
    const expected = (e && typeof e === 'object' && !Array.isArray(e))
      ? { scrape_runs: e.scrape_runs, health_events: e.health_events }
      : e;
    return { olderThanDays: opts.olderThanDays, cutoff: opts.cutoff, expected, digest: opts.digest };
  }
  const TRIM_BAD_REQUEST = Object.freeze({ error: 'Choose a whole number of days, 30 or more.', code: 'invalid-days' });

  ipcMain.handle(CHANNELS.STORAGE.TRIM_PREVIEW, (event, opts) => {
    validateSender(event);
    const clean = _trimOpts(opts);
    if (!clean) return { ...TRIM_BAD_REQUEST };
    try {
      const res = require('./v2/write-models/retention').previewTrim(clean);
      return _trimRefusal(res) || res;
    } catch (err) {
      log.error('[storage] storage:trimPreview failed:', err.message);
      return { error: 'The trim preview did not finish.', code: 'preview-failed' };
    }
  });

  ipcMain.handle(CHANNELS.STORAGE.TRIM_RUN, async (event, opts) => {
    validateSender(event);
    const clean = _trimOpts(opts, { withPreview: true });
    if (!clean) return { ...TRIM_BAD_REQUEST };
    try {
      const res = await require('./v2/write-models/retention').runTrim(clean);
      return _trimRefusal(res) || res;
    } catch (err) {
      log.error('[storage] storage:trimRun failed:', err.message);
      return { error: 'The trim did not finish.', code: 'trim-failed' };
    }
  });

  ipcMain.handle(CHANNELS.SETTINGS.SAVE, async (event, data) => {
    validateSender(event);
    let sanitized;
    try {
      sanitized = validateSettingsPatch(data);
    } catch (err) {
      return { success: false, error: err.message, code: 'INVALID_SETTINGS' };
    }
    const existing = store.loadSettings();
    // 1.8.4: a full save never turns collector mode on without an allowed role.
    if (_collectorModeRoleRefusal(sanitized, () => existing)) sanitized.collectorMode = existing.collectorMode === true;
    // Preserve secrets unless explicitly replaced with non-empty values
    if (!sanitized.apifyToken || sanitized.apifyToken.length === 0) {
      sanitized.apifyToken = existing.apifyToken || '';
    }
    if (!sanitized.youtubeApiKey || sanitized.youtubeApiKey.length === 0) {
      sanitized.youtubeApiKey = existing.youtubeApiKey || '';
    }
    if (!sanitized.facebookAccessToken || sanitized.facebookAccessToken.length === 0) {
      sanitized.facebookAccessToken = existing.facebookAccessToken || '';
    }
    if (!sanitized.twitchClientSecret || sanitized.twitchClientSecret.length === 0) {
      sanitized.twitchClientSecret = existing.twitchClientSecret || '';
    }
    const saveResult = await store.saveSettings(sanitized);
    void reconcileEditionSync();
    return saveResult;
  });

  // Partial settings patch with optimistic concurrency (Stream 2C).
  // Payload: { patch: Partial<Settings>, expectedRevision: number }
  ipcMain.handle(CHANNELS.SETTINGS.PATCH, async (event, payload) => {
    validateSender(event);
    const patchInput = payload && payload.patch;
    const expectedRevision = payload && payload.expectedRevision;
    let sanitized;
    try {
      sanitized = validateSettingsPatch(patchInput);
    } catch (err) {
      return { success: false, error: err.message, code: 'INVALID_PATCH' };
    }
    const collectorRefusal = _collectorModeRoleRefusal(sanitized);
    if (collectorRefusal) return collectorRefusal;

    try {
      if (typeof store.savePartialSettings === 'function') {
        const result = await store.savePartialSettings(sanitized, { expectedRevision });
        // Expected shape from Stream 2A: { revision: number } or throws on stale.
        const newRev = result && typeof result.revision === 'number'
          ? result.revision
          : (typeof store.loadSettingsRevision === 'function' ? store.loadSettingsRevision() : undefined);
        _onSettingsPatchForRole(sanitized);
        if (sanitized && Object.prototype.hasOwnProperty.call(sanitized, 'editionSync')) void reconcileEditionSync();
        return { success: true, revision: newRev };
      }
      // TODO(Stream 2A): replace this fallback with savePartialSettings once it lands.
      // Fallback shim: merge onto current settings and full-save. Even here we
      // honor expectedRevision when provided so that two concurrent renderers
      // cannot silently clobber each other's writes during rollback builds.
      const existing = store.loadSettings();
      const currentRev = typeof existing._revision === 'number' ? existing._revision : 0;
      if (typeof expectedRevision === 'number' && expectedRevision !== currentRev) {
        return {
          success: false,
          error: 'settings changed elsewhere, please retry',
          code: 'STALE_REVISION',
        };
      }
      const merged = { ...existing, ...sanitized };
      // Preserve secrets the renderer never holds if the patch didn't set them.
      if (!merged.apifyToken && existing.apifyToken) merged.apifyToken = existing.apifyToken;
      if (!merged.youtubeApiKey && existing.youtubeApiKey) merged.youtubeApiKey = existing.youtubeApiKey;
      if (!merged.facebookAccessToken && existing.facebookAccessToken) merged.facebookAccessToken = existing.facebookAccessToken;
      if (!merged.twitchClientSecret && existing.twitchClientSecret) merged.twitchClientSecret = existing.twitchClientSecret;
      await store.saveSettings(merged);
      _onSettingsPatchForRole(sanitized);
      if (Object.prototype.hasOwnProperty.call(sanitized, 'editionSync')) void reconcileEditionSync();
      return { success: true, revision: currentRev };
    } catch (err) {
      // Optimistic-concurrency mismatch convention: store throws with
      // err.code === 'STALE_REVISION' (Stream 2A). Normalize to a renderer-
      // friendly shape instead of propagating the raw throw.
      if (err && (err.code === 'STALE_REVISION' || /stale revision/i.test(err.message || ''))) {
        return {
          success: false,
          error: 'settings changed elsewhere, please retry',
          code: 'STALE_REVISION',
        };
      }
      // fix16 w-ipc: pass the store's code through (E_SECRETS_UNAVAILABLE vs
      // E_SECRETS_CORRUPT) so the renderer can tell them apart.
      const out = { success: false, error: (err && err.message) || 'Failed to patch settings' };
      if (err && typeof err.code === 'string' && err.code) out.code = err.code;
      return out;
    }
  });

  // Accounts
  ipcMain.handle(CHANNELS.ACCOUNTS.LIST, (event) => { validateSender(event); return store.loadAccounts(); });

  ipcMain.handle(CHANNELS.ACCOUNTS.ADD, async (event, account) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.ACCOUNTS.ADD, roRefusal);
    let sanitized;
    try {
      // Assign an id before validation so validateAccountPayload sees a valid UUID.
      const incoming = { ...(account || {}), id: uuidv4() };
      sanitized = validateAccountPayload(incoming);
    } catch (err) {
      return { error: err.message };
    }
    const result = await store.addAccount(sanitized);
    // The mirror inserts new platforms with persona_id = NULL; the Personas
    // screen + persona-scoped views only show assigned platforms. Assign the
    // freshly-added platforms to the artist's primary persona so they're visible.
    await _assignNewPlatformsToPrimary(sanitized.id, sanitized.name);
    return result;
  });

  ipcMain.handle(CHANNELS.ACCOUNTS.REMOVE, async (event, id) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.ACCOUNTS.REMOVE, roRefusal);
    validateAccountId(id);
    // 2026-09-25 optimize-16 (w0-11 audit): a refused removal (the purge could
    // not finish, so nothing changed) comes back as { error } for the drawer.
    try {
      // Review 9 LOW (b): an artist a pending reorganisation moves rows of is
      // not removed (its rows would be purged before the merge moves them):
      // refused, nothing lost. Checked under the owner-tool mutex so no tool
      // starts or settles in between.
      return await require('./team/owner-tool-lock').runExclusive(async () => {
        const held = _pendingReorganisationRefusal(id, 'removed');
        if (held) return held;
        return store.removeAccount(id);
      }, { label: 'Removing this artist' });
    } catch (err) {
      log.warn('[accounts:remove] refused:', err.message);
      return { error: err.message };
    }
  });
  // optimize-16 w0-11: READ-ONLY dry run for the Remove-artist confirmation —
  // exactly what ACCOUNTS.REMOVE would erase from this Mac (the same
  // ACCOUNT_PURGE_PLAN the purge runs). Writes nothing; takes no lock.
  ipcMain.handle(CHANNELS.ACCOUNTS.REMOVAL_PREVIEW, async (event, id) => {
    validateSender(event);
    try {
      validateAccountId(id);
    } catch (err) {
      return { error: err.message };
    }
    try {
      return require('./store/accounts-store').previewRemoveAccount(id);
    } catch (err) {
      log.warn('[accounts:removal-preview] failed:', err.message);
      return { error: err.message || 'Could not count this artist\'s history' };
    }
  });
  // 2026-09-25 optimize-16 w1e (unit 1.5): READ-ONLY — what each account holds
  // on this Mac, for the Accounts & history sheet. Counts existing rows only;
  // writes nothing; takes no lock.
  ipcMain.handle(CHANNELS.ACCOUNTS.HISTORY_SUMMARY, async (event, id) => {
    validateSender(event);
    try {
      validateAccountId(id);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { loadAccountHistory } = require('./v2/read-models/account-history-read-model');
      const result = loadAccountHistory(id);
      if (result && result.error === 'not_found') return { error: 'That artist is not on this Mac.' };
      return result;
    } catch (err) {
      log.warn('[accounts:history-summary] failed:', err.message);
      return { error: err.message || 'Could not read this artist\'s history' };
    }
  });
  ipcMain.handle(CHANNELS.ACCOUNTS.UPDATE, async (event, account) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.ACCOUNTS.UPDATE, roRefusal);
    let sanitized;
    try {
      validateAccountId(account && account.id);
      sanitized = validateAccountPayload(account);
    } catch (err) {
      return { error: err.message };
    }
    const result = await store.updateAccount(sanitized);
    // Newly-enabled platforms mirror in with persona_id = NULL — assign them to
    // the artist's primary persona so they appear on the Personas screen.
    await _assignNewPlatformsToPrimary(sanitized.id, sanitized.name);
    return result;
  });

  // Hard-delete a single platform account + ALL its history (D11). The user
  // chose a destructive "Remove account" (not a mere un-assign), so this:
  //   1) removes the platform from the live account in accounts.json — the
  //      re-mirror drops the account_platforms row so it can't reappear, and
  //   2) purges the SQLite time-series the mirror leaves behind (snapshots,
  //      posts + derived rows) for (accountId, platformKey).
  // Artist-level release/stream data is untouched (it isn't per-platform).
  ipcMain.handle(CHANNELS.ACCOUNTS.DELETE_PLATFORM, async (event, accountId, platformKey) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.ACCOUNTS.DELETE_PLATFORM, roRefusal);
    try {
      validateAccountId(accountId);
    } catch (err) {
      return { error: err.message };
    }
    if (typeof platformKey !== 'string' || !platformKey.trim()) {
      return { error: 'platformKey is required' };
    }
    // Review 9 LOW (b): its history is not purged while a pending
    // reorganisation still has to move it.
    const heldByBundle = _pendingReorganisationRefusal(accountId, 'changed');
    if (heldByBundle) return heldByBundle;
    const data = store.loadAccounts();
    const account = (data.accounts || []).find((a) => a.id === accountId);
    if (!account) return { error: 'account not found' };
    if (!account.platforms || !account.platforms[platformKey]) {
      return { error: 'platform not found on account' };
    }
    // 1) Purge the SQLite history the mirror preserves by design.
    // 2) Only then drop the platform from the live account (re-mirror removes
    //    the row). fix16 ipc-guard (ipc-surface-r1-3): the purge used to run
    //    second with its failure swallowed, so a locked or closed DB still
    //    answered ok while every post stayed behind, unreachable, ready to
    //    attach to the next account added under this compound key. A failed
    //    purge now changes nothing; a purge that worked followed by a failed
    //    account write is safe (the next mirror re-adds an EMPTY platform).
    // Both steps run under withAccountQuiesced so any in-flight scrape for this
    // account finishes before the platform row + history are deleted.
    let purge = null;
    let accountWriteError = null;
    let leaseRefusal = null;
    // A streaming platform's history is that service's team partition: with the
    // team lock live the purge runs under its lease (catch-up, purge, publish).
    const leaseSvc = (() => {
      try {
        const k = require('./capture/team-capture').leaseServiceFor(platformKey);
        return k && k !== 'pitches' ? k : null;
      } catch (_) { return null; }
    })();
    try {
      await scrapeGate.withAccountQuiesced(accountId, async () => {
        // Review 9 LOW (b): again under the lock (a tool may have left a pending bundle since).
        const heldNow = _pendingReorganisationRefusal(accountId, 'changed');
        if (heldNow) { leaseRefusal = heldNow; return; }
        try {
          const { purgePlatformData, platformDataScope } = require('./v2/write-models/accounts');
          // Review F1: a purge the team never got is undone exactly, these rows included.
          purge = await _ownerToolUnderLease({ service: leaseSvc, accountId, label: 'history delete', extraScopes: platformDataScope({ accountId, platformKey }) },
            () => purgePlatformData({ accountId, platformKey }));
          if (purge && purge.ok !== true && purge.error && purge.code) { leaseRefusal = purge; purge = null; return; }
        } catch (err) {
          log.warn(`[accounts:delete-platform] history purge failed for ${accountId}/${platformKey}:`, err.message);
          purge = null;
        }
        if (!purge || purge.ok !== true) return;
        const nextPlatforms = { ...account.platforms };
        delete nextPlatforms[platformKey];
        try {
          await store.updateAccount({ ...account, platforms: nextPlatforms });
        } catch (err) {
          accountWriteError = err;
        }
      });
    } catch (err) {
      return { error: err.message };
    }
    if (leaseRefusal) return { error: leaseRefusal.error, code: leaseRefusal.code, ...(leaseRefusal.holder ? { holder: leaseRefusal.holder } : {}) };
    if (!purge || purge.ok !== true) return { error: 'Could not delete that history, so nothing changed.' };
    if (accountWriteError) {
      log.warn(`[accounts:delete-platform] history purged but the account write failed for ${accountId}/${platformKey}:`, accountWriteError.message);
      return {
        error: 'The history was removed, but the platform is still listed on this artist. Remove it again to finish.',
        code: 'E_PLATFORM_STILL_LISTED',
        purge,
      };
    }
    return { ok: true, removed: platformKey, purge };
  });

  // TODO(Stream 2A): startup quarantine for malformed accounts. When
  // store.quarantineMalformedAccounts() lands, wire it into main.js boot so
  // existing accounts that fail validateAccountPayload get moved into
  // accounts-corrupt.json and the app still boots. Deferred here because
  // store.js is off-limits for this stream.

  // Scraping
  const _scrapeDebounce = new Set();
  // SCRAPE.RUN removed — no renderer/social caller

  // Quick per-platform refresh: same runner, just a hard-clamped maxPosts.
  // Uses a per-(account, platform) debounce key so refreshing one platform
  // doesn't block refreshing a different platform for the same artist.
  const _refreshDebounce = new Set();
  ipcMain.handle(CHANNELS.SCRAPE.REFRESH, async (event, accountId, platform, opts) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return { ..._readerRefusalFor(CHANNELS.SCRAPE.REFRESH, roRefusal), success: false };
    const collectorRefusal = _collectorManualRefusal();
    if (collectorRefusal) return collectorRefusal;
    validateAccountId(accountId);
    validatePlatform(platform);
    // maxPosts is clamped inside runScraper via _clampMaxPosts; we only
    // enforce a sane renderer-facing cap here (20 is the product intent).
    const rawMax = (opts && typeof opts === 'object' && Number.isFinite(Number(opts.maxPosts)))
      ? Number(opts.maxPosts)
      : 20;
    const maxPosts = Math.max(1, Math.min(50, Math.floor(rawMax)));
    const key = `${accountId}:${platform}`;
    if (_refreshDebounce.has(key)) {
      return { success: false, error: 'A refresh is already queued for this platform' };
    }
    _refreshDebounce.add(key);
    const win = BrowserWindow.fromWebContents(event.sender);
    try {
      // U5: the runner takes an injected emit(channel, payload) sink, not the
      // window itself. makeWindowEmitter keeps the destroyed-window guard and
      // the exact channel/payload passthrough.
      const { runScraper, makeWindowEmitter } = require('./scraper-runner'); // PERF-152: lazy
      return await runScraper(accountId, platform, makeWindowEmitter(win), { maxPosts });
    } catch (err) {
      // Honest refresh outcome: runScraper REJECTS on a failed/cancelled run
      // (finishRun already wrote the terminal 'failed'/'cancelled' row before
      // throwing — see scraper-runner.js's catch block). Previously that
      // rejection just propagated as a raw IPC error; callers that swallow
      // errors (e.g. the Health screen's quick-retry action) then looked
      // silently "done" even though the run finished FAILED. Return the same
      // { success:false } shape success-path callers already check, carrying
      // the classified taxonomy so the renderer can show an honest failure
      // toast instead of masking it.
      const cancelled = err && err.code === 'CANCELLED';
      const code = cancelled ? 'CANCELLED' : classifyError(err && err.message, { platformKey: platform });
      const resolved = resolveError(code, { platformLabel: platform, rawMessage: err && err.message });
      return {
        success: false,
        cancelled,
        error: (err && err.message) || 'Refresh failed',
        code,
        plainCause: resolved.plainCause,
      };
    } finally {
      _refreshDebounce.delete(key);
      // U2 scrape-run completion seam, on the TERMINAL path — same posture as
      // SCRAPE.RUN_ALL below. A single-platform refresh IS a scrape completion:
      // it lands observations worth syncing, and both outcomes reach here
      // (the catch above returns a { success:false } shape rather than
      // rethrowing, so success and failure alike pass through this `finally`).
      // A refresh REFUSED by the debounce returns before the `try`, so it never
      // reaches this seam — nothing terminal happened, nothing to sync.
      // Fire-and-forget, coalesced, gated on settings.syncAutoAfterScrape —
      // see _triggerSyncAfterScrapeCompletion, which never throws, so it is
      // safe inside this `finally`.
      _triggerSyncAfterScrapeCompletion();
    }
  });

  // Per-accountId debounce mirroring _refreshDebounce: a double-click on
  // "Run all" must not spawn two concurrent bulk runs (and two back-to-back
  // Sheets auto-syncs). Per-platform scrapes are still coalesced inside the
  // runner; this guards the orchestration. (DEEP-018)
  const _runAllDebounce = new Set();
  ipcMain.handle(CHANNELS.SCRAPE.RUN_ALL, async (event, accountId) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return { ..._readerRefusalFor(CHANNELS.SCRAPE.RUN_ALL, roRefusal), success: false };
    const collectorRefusal = _collectorManualRefusal();
    if (collectorRefusal) return collectorRefusal;
    validateAccountId(accountId);
    if (_runAllDebounce.has(accountId)) {
      return { success: false, error: 'A full run is already in progress for this artist' };
    }
    _runAllDebounce.add(accountId);
    const win = BrowserWindow.fromWebContents(event.sender);
    try {
      // U5: injected event sink, not the window (see SCRAPE.REFRESH above).
      const { runAllScrapers, makeWindowEmitter } = require('./scraper-runner'); // PERF-152: lazy
      return await runAllScrapers(accountId, makeWindowEmitter(win));
    } finally {
      _runAllDebounce.delete(accountId);
      // U2 scrape-run completion seam, on the TERMINAL path (luna r1 F3).
      // ANY terminal outcome fires it exactly once — success, partial, AND
      // failure/rejection: a run that failed part-way may still have landed
      // observations worth syncing, and the pre-fix placement (after the
      // `await`, before the return) silently skipped the cadence on every
      // failed run. Fire-and-forget, coalesced, gated on
      // settings.syncAutoAfterScrape — see _triggerSyncAfterScrapeCompletion,
      // which never throws, so it is safe inside this `finally`.
      _triggerSyncAfterScrapeCompletion();
    }
  });

  // 1.8.4 (owner ruling 2026-11-20, collector mode): "Run sweep now". The
  // decision and every limit live in electron/main.js requestSweepNow — the
  // same gates as the timer, one sweep at a time, refused (never queued) when
  // busy, offline, already swept today or within an hour of the last start.
  ipcMain.handle(CHANNELS.SCRAPE.RUN_SWEEP_NOW, async (event) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return { ..._readerRefusalFor(CHANNELS.SCRAPE.RUN_SWEEP_NOW, roRefusal), success: false };
    try {
      return require('./main').requestSweepNow();
    } catch (err) {
      log.error('[ipc] run sweep now failed:', err && err.message);
      return { ok: false, success: false, code: 'E_SWEEP_FAILED', error: 'The sweep could not start.' };
    }
  });

  // CANCEL_ALL handler removed 2026-08-31 (IPC reaping) — channel had zero renderer callers.

  ipcMain.handle(CHANNELS.SCRAPE.CANCEL_ACCOUNT, (event, accountId) => {
    validateSender(event);
    validateAccountId(accountId);
    const { cancelScrapesForAccount } = require('./scraper-runner'); // PERF-152: lazy
    const canceled = cancelScrapesForAccount(accountId);
    return { ok: true, canceled };
  });

  // CANCEL_PLATFORM handler removed 2026-08-31 (IPC reaping) — channel had zero renderer callers.

  // DATA.LOAD removed — no renderer caller
  ipcMain.handle(CHANNELS.DATA.HISTORY, (event, accountId, opts) => {
    validateSender(event);
    validateAccountId(accountId);
    // validateTrendsOpts extracts/validates both rangeDays and the optional
    // personaId; loadTrends reads opts.personaId to scope the chart to a persona.
    const cleanOpts = validateTrendsOpts(opts);
    const { loadTrends } = require('./v2/read-models/trends-read-model');
    return loadTrends(accountId, cleanOpts);
  });

  // DATA.EXPORT_CSV removed — superseded by export:save (no renderer caller)

  // ---------------------------------------------------------------------------
  // Setup profile — shareable export/import bundle (no secrets or sessions).
  // ---------------------------------------------------------------------------
  const setupProfile = require('./setup-profile');

  ipcMain.handle(CHANNELS.SETUP.EXPORT, async (event) => {
    validateSender(event);
    const win = BrowserWindow.fromWebContents(event.sender);
    const bundle = setupProfile.buildBundle();
    const defaultName = `fanmetrics-setup-${new Date().toISOString().slice(0, 10)}.json`;
    const { filePath, canceled } = await _showSaveDialogVisible(win, {
      title: 'Export setup profile',
      defaultPath: defaultName,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    try {
      return setupProfile.writeBundleToPath(filePath, bundle);
    } catch (err) {
      log.error('[setup-profile] export failed:', err.message);
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.SETUP.IMPORT, async (event) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.SETUP.IMPORT, roRefusal);
    const win = BrowserWindow.fromWebContents(event.sender);
    const { filePaths, canceled } = await dialog.showOpenDialog(win, {
      title: 'Import setup profile',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (canceled || !filePaths || filePaths.length === 0) return { ok: false, canceled: true };
    const [importPath] = filePaths;
    try {
      const raw = fs.readFileSync(importPath, 'utf8');
      const bundle = JSON.parse(raw);
      return await setupProfile.applyBundle(bundle);
    } catch (err) {
      log.error('[setup-profile] import failed:', err.message);
      return { ok: false, error: err.message };
    }
  });

  // ---------------------------------------------------------------------------
  // Workspace transfer — full backup/restore bundle (zip). Separate from
  // setup-profile: carries history/SQLite + companion stores, excludes
  // sessions/secrets/AI cache/usage log, and REPLACES the destination
  // workspace on import. Requires explicit user confirmation before the
  // destructive step; offers an optional safety backup first.
  // ---------------------------------------------------------------------------
  const workspaceTransfer = require('./workspace-transfer');

  ipcMain.handle(CHANNELS.WORKSPACE_TRANSFER.EXPORT, async (event, opts) => {
    validateSender(event);
    // 2026-09-25 optimize-16 w1e (decision 18): the optional per-Mac board
    // (Today layout + pins), checked before the save dialog. Audit fix
    // 2026-09-25 (L3): a board that fails the check never blocks the export —
    // the database is what matters. It is left out, and `boardSkipped` tells
    // the renderer why so the owner hears it.
    let board = null;
    let boardSkipped = null;
    try {
      board = workspaceTransfer.sanitizeBoard(opts && typeof opts === 'object' ? opts.board : null);
    } catch (err) {
      board = null;
      boardSkipped = err.message;
    }
    const win = BrowserWindow.fromWebContents(event.sender);
    const defaultName = `fanmetrics-workspace-${new Date().toISOString().slice(0, 10)}.zip`;
    const { filePath, canceled } = await _showSaveDialogVisible(win, {
      title: 'Export workspace transfer',
      defaultPath: defaultName,
      filters: [{ name: 'Workspace transfer (.zip)', extensions: ['zip'] }],
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    try {
      const result = workspaceTransfer.exportWorkspace(
        app.getPath('userData'),
        filePath,
        { appVersion: app.getVersion(), board },
      );
      return {
        ok: true,
        path: result.path,
        counts: result.counts,
        manifest: result.manifest,
        boardSkipped: boardSkipped || result.boardSkipped || null,
      };
    } catch (err) {
      log.error('[workspace-transfer] export failed:', err.message);
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.WORKSPACE_TRANSFER.IMPORT, async (event, opts) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.WORKSPACE_TRANSFER.IMPORT, roRefusal);
    const win = BrowserWindow.fromWebContents(event.sender);
    const userData = app.getPath('userData');
    // Audit fix 2026-09-25 (store L3): the renderer may hand in THIS Mac's
    // board ({ board }) so the optional safety backup carries the Today layout
    // and pins it is about to replace. A board that fails the check is left
    // out of the backup; it never blocks the import.
    let backupBoard = null;
    try {
      backupBoard = workspaceTransfer.sanitizeBoard(opts && typeof opts === 'object' ? opts.board : null);
    } catch (err) {
      backupBoard = null;
      log.warn('[workspace-transfer] this Mac\'s board left out of the safety backup:', err.message);
    }

    // Step 1 — let the user pick a bundle.
    const { filePaths, canceled } = await dialog.showOpenDialog(win, {
      title: 'Import workspace transfer',
      properties: ['openFile'],
      filters: [{ name: 'Workspace transfer (.zip)', extensions: ['zip'] }],
    });
    if (canceled || !filePaths || filePaths.length === 0) return { ok: false, canceled: true };
    const [zipPath] = filePaths;

    // Step 2 — validate the bundle BEFORE touching the destination, so a bad
    // zip can't even get the user to the destructive-confirm step.
    let preview;
    try {
      preview = workspaceTransfer.inspectBundle(zipPath);
    } catch (err) {
      log.error('[workspace-transfer] bundle validation failed:', err.message);
      return { ok: false, error: `Invalid workspace bundle: ${err.message}` };
    }

    // Step 3 — destructive-replace confirmation. Required whenever the local
    // workspace has content that would be clobbered; we still show a sanity
    // prompt when the workspace is empty so the user always knows what they
    // clicked.
    const hasLocal = workspaceTransfer.destinationHasWorkspace(userData);
    const replaceMsg = hasLocal
      ? 'Importing will REPLACE your current Fanmetrics workspace (accounts, history, analytics) with the contents of this bundle. This cannot be undone automatically.'
      : 'Import this workspace bundle into Fanmetrics?';
    const replaceDetail = [
      'Browser sessions on this machine will NOT be changed.',
      'API keys (Apify / YouTube) on this machine will be cleared after import — you will need to re-enter them.',
      'The app will need to restart after import completes.',
    ].join('\n');
    const replaceResult = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ['Cancel', 'Replace workspace'],
      defaultId: 0,
      cancelId: 0,
      title: 'Replace workspace?',
      message: replaceMsg,
      detail: replaceDetail,
    });
    if (replaceResult.response !== 1) return { ok: false, canceled: true };

    // Step 4 — safety-backup opt-in. Only prompt when the destination has
    // something worth preserving.
    let backupPath = null;
    if (hasLocal) {
      const backupChoice = await dialog.showMessageBox(win, {
        type: 'question',
        buttons: ['Cancel', 'Skip backup', 'Create safety backup'],
        defaultId: 2,
        cancelId: 0,
        title: 'Create a safety backup first?',
        message: 'Save a zip of the current workspace before it is replaced?',
        detail: 'Choose "Create safety backup" to save your current workspace to a file you pick next. Choose "Skip backup" to replace immediately with no backup. Choose "Cancel" to abort the import.',
      });
      if (backupChoice.response === 0) return { ok: false, canceled: true };
      if (backupChoice.response === 2) {
        const backupName = `fanmetrics-workspace-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.zip`;
        const saveResult = await _showSaveDialogVisible(win, {
          title: 'Save safety backup',
          defaultPath: backupName,
          filters: [{ name: 'Workspace backup (.zip)', extensions: ['zip'] }],
        });
        if (saveResult.canceled || !saveResult.filePath) return { ok: false, canceled: true };
        backupPath = saveResult.filePath;
      }
    }

    // Step 5 — perform the import. Quiesce all in-flight scrapes first so no
    // scrape write-back races with the DB replacement. Then close SQLite so we
    // can replace the file on disk cleanly; a closeDatabase failure aborts the
    // import with the workspace unchanged (onBeforeReplace now re-throws).
    // The imported DB will be reopened after the app restarts.
    try {
      const result = await scrapeGate.withWorkspaceQuiesced(async () => workspaceTransfer.importWorkspace(zipPath, userData, {
        backupPath,
        backupBoard,
        onBeforeReplace: () => {
          const db = require('./v2/db');
          if (db && typeof db.closeDatabase === 'function') db.closeDatabase();
        },
      }));

      // Step 6 — schedule relaunch. Return the success payload first; the
      // renderer will surface it and the app will relaunch shortly after.
      // 3000ms: allows IPC response serialization + renderer render cycle to
      // complete before the process exits. 1200ms was too tight on slow disks.
      // 2026-09-25 optimize-16 w1e (decision 18) + audit fix M1: the renderer
      // writes the bundle's board.json into local storage on receiving this
      // result, and app.exit() skips the normal quit path. So at 3000ms main
      // flushes local storage (flushStorageData() returns void and cannot be
      // awaited), and only 750ms LATER relaunches — never in the same tick.
      // workspace-transfer.js scheduleImportRelaunch owns that order (tested).
      try {
        workspaceTransfer.scheduleImportRelaunch({
          flush: () => {
            if (event.sender && event.sender.session) event.sender.session.flushStorageData();
          },
          relaunch: () => {
            app.relaunch();
            app.exit(0);
          },
          onError: (stage, err) => {
            const msg = err && err.message ? err.message : String(err);
            if (stage === 'relaunch') log.error('[workspace-transfer] relaunch failed:', msg);
            else log.warn('[workspace-transfer] local-storage flush before relaunch failed:', msg);
          },
        });
      } catch (err) {
        log.warn('[workspace-transfer] relaunch scheduling failed:', err.message);
      }

      return {
        ok: true,
        reloadRequired: true,
        backupPath: result.backupPath || null,
        counts: result.counts,
        manifest: preview.manifest,
        // decision 18: the bundle's per-Mac board (unknown keys dropped), for
        // the renderer to restore into this Mac's local storage; null when the
        // bundle has none (older bundles) or it did not validate.
        board: result.board || null,
      };
    } catch (err) {
      log.error('[workspace-transfer] import failed:', err.message);
      return { ok: false, error: err.message };
    }
  });

  // SCRAPE.HISTORY removed — no renderer/social caller

  // CALENDAR.LOAD removed — superseded by v2:calendar:load

  // POST_INDEX.REFRESH (post:refresh) removed — no renderer/social caller
  // POST_INDEX.LOAD (postindex:load) removed — no renderer/social caller
  // SCRAPE.RUN_ALL_ACCOUNTS removed — no renderer/social caller
  // USAGE.REPORT and USAGE.LOG removed — no renderer/social callers; usage-tracker.js stays for internal accounting

  // Platform auth handlers. Under the platform-scoped session model there is
  // exactly ONE saved session per platform across the whole workspace. The
  // legacy `username` / `pageId` arg is now optional and ignored for storage
  // path resolution — it's still accepted for backward compatibility with
  // older renderer callers.
  ipcMain.handle(CHANNELS.INSTAGRAM.LOGIN, async (event, _username) => {
    validateSender(event);
    try {
      const { openLoginWindow } = require('./instagram-browser');
      return await openLoginWindow(null, app.getPath('userData'));
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
  ipcMain.handle(CHANNELS.INSTAGRAM.CHECK_SESSION, (event, _username) => {
    validateSender(event);
    const { checkSession } = require('./instagram-browser');
    return checkSession(null, app.getPath('userData'));
  });
  ipcMain.handle(CHANNELS.INSTAGRAM.LOGOUT, (event, _username, opts) => {
    validateSender(event);
    const { clearSession } = require('./instagram-browser');
    // IG-3: opts (e.g. { confirmShared: true }) must reach clearSession —
    // it's what lets a caller consciously override the shared-session
    // refusal instead of the refusal being unreachable from the renderer.
    return clearSession(null, app.getPath('userData'), opts);
  });

  ipcMain.handle(CHANNELS.FACEBOOK.LOGIN, async (event, _pageId) => {
    validateSender(event);
    try {
      const { openLoginWindow } = require('./facebook-browser');
      return await openLoginWindow(null, app.getPath('userData'));
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
  ipcMain.handle(CHANNELS.FACEBOOK.CHECK_SESSION, (event, _pageId) => {
    validateSender(event);
    const { checkSession } = require('./facebook-browser');
    return checkSession(null, app.getPath('userData'));
  });
  ipcMain.handle(CHANNELS.FACEBOOK.LOGOUT, (event, _pageId, opts) => {
    validateSender(event);
    const { clearSession } = require('./facebook-browser');
    return clearSession(null, app.getPath('userData'), opts);
  });

  ipcMain.handle(CHANNELS.TIKTOK.LOGIN, async (event, _username) => {
    validateSender(event);
    try {
      const { openLoginWindow } = require('./tiktok-browser');
      return await openLoginWindow(null, app.getPath('userData'));
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
  ipcMain.handle(CHANNELS.TIKTOK.CHECK_SESSION, (event, _username) => {
    validateSender(event);
    const { checkSession } = require('./tiktok-browser');
    return checkSession(null, app.getPath('userData'));
  });
  ipcMain.handle(CHANNELS.TIKTOK.LOGOUT, (event, _username, opts) => {
    validateSender(event);
    const { clearSession } = require('./tiktok-browser');
    return clearSession(null, app.getPath('userData'), opts);
  });

  // Read-only session inventory. Now returns one card per supported platform
  // plus the artists that reference each platform — scanned from the
  // accounts store, not persisted as session metadata.
  ipcMain.handle(CHANNELS.SESSIONS.LIST, (event) => {
    validateSender(event);
    const { listAllSessions } = require('./sessions');
    const sessions = listAllSessions(app.getPath('userData')).map((s) => ({
      ...s,
      artists: _artistsUsingPlatform(s.platform),
    }));
    return { sessions };
  });

  // SHELL.BOOTSTRAP removed — no renderer/social caller
  // DASHBOARD.LOAD removed — superseded by v2:dashboard:load (no renderer/social caller)

  // External links — strict URL validation (https-only, no credentials, no local hosts)
  ipcMain.handle(CHANNELS.SHELL.OPEN_EXTERNAL, (event, url) => {
    validateSender(event);
    if (!_isAllowedExternalUrl(url)) {
      log.warn('Blocked open-external: URL rejected by policy:', url);
      return { ok: false, code: 'BLOCKED_URL' };
    }
    return shell.openExternal(url);
  });

  // Artist-update draft only: a bare mailto: URL. Not a general opener.
  ipcMain.handle(CHANNELS.SHELL.OPEN_MAIL, async (event, url) => {
    validateSender(event);
    if (!_isAllowedMailtoUrl(url)) {
      return { ok: false, code: url && String(url).length > MAILTO_MAX_LENGTH ? 'TOO_LONG' : 'BLOCKED_URL' };
    }
    try {
      await shell.openExternal(url);
      return { ok: true };
    } catch (_) {
      return { ok: false, code: 'OPEN_FAILED' };
    }
  });

  // ---------------------------------------------------------------------------
  // MEDIA — remote post-cover image proxy + on-disk cache.
  // TikTok/Instagram CDN images block hotlinking from the renderer (file://
  // origin), so main fetches the bytes. The full data URL string is cached on
  // disk keyed by sha1(url) so covers persist even after the CDN URL expires.
  // Any fetch/parse/timeout failure returns { error } — never throws to the
  // renderer.
  //
  // 154-6 A1 — WHAT COMES BACK CHANGED, and why. The reply now leads with
  //   { coverUrl: 'sa-cover://<sha1>', key }
  // and the renderer puts THAT in `<img src>`: a cover is a resource the image
  // loader fetches lazily and decodes at paint size, not a multi-megabyte
  // string inlined into the HTML of every render (the measured defect: 10.5 MB
  // of Content-route HTML, 79.7 MP decoded for 3.1 MP displayed).
  // `dataUrl` is still present and still self-contained — it is the
  // DOWNSCALED variant now (<= 640 px long edge), which is what the export and
  // report surfaces need and all they ever painted. When the bytes cannot be
  // decoded at all there is no small variant: `coverUrl` is absent and
  // `dataUrl` is the verbatim original, i.e. exactly the old behaviour.
  // ---------------------------------------------------------------------------
  ipcMain.handle(CHANNELS.MEDIA.COVER, async (event, url) => {
    validateSender(event);

    // Validate: non-empty string + http/https URL only.
    if (typeof url !== 'string' || url.length === 0) return { error: 'invalid url' };
    let parsed;
    try {
      parsed = new URL(url);
    } catch (_) {
      return { error: 'invalid url' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { error: 'invalid url' };
    }

    const cacheDir = path.join(app.getPath('userData'), 'cover-cache');
    const key = coverProtocol.coverKey(url);
    const cacheFile = path.join(cacheDir, key);

    // Small-variant hit: the cheapest path, and the common one. No original
    // has to be read or re-encoded to answer with the resource URL.
    const smallHit = _smallCoverPayload(key, null);
    if (smallHit) { _recordCoverAlias(url, key); return { key, ...smallHit }; }

    // Original-cache hit: the file stores the full data URL string. Derive the
    // small variant from it once, then answer as above.
    try {
      const cached = fs.readFileSync(cacheFile, 'utf8');
      if (cached) {
        const derived = _smallCoverPayload(key, _bytesFromDataUrl(cached));
        _recordCoverAlias(url, key);
        if (derived) return { key, ...derived };
        return { key, dataUrl: cached };
      }
    } catch (_) {
      // miss / unreadable — fall through to fetch
    }

    // numbers-17: the same image cached under an earlier (or later) signed
    // link for this post — shown from disk, no fetch.
    const aliased = _coverFromAlias(url, key);
    if (aliased) return aliased;

    // numbers-17: a signed link past its own expiry can only 403. Do not
    // spend a request on it; the caller draws the designed tile.
    if (coverFreshness.isCoverExpired(url)) return { error: 'cover link expired' };

    // Cache miss: fetch with a desktop Chrome UA + ~10s timeout + size cap.
    const MAX_BYTES = 6 * 1024 * 1024; // ~6 MB
    const UA =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
      '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      // xss-a-r2-5: resolve + refuse loopback/private/link-local targets, and
      // follow redirects by hand so every hop is re-checked.
      let res = await guardedCoverFetch(url, {
        headers: { 'User-Agent': UA },
        signal: controller.signal,
      });
      // numbers-17: YouTube does not generate maxresdefault.jpg for every
      // upload (a 404 with a grey placeholder). hqdefault always exists; it
      // is requested only after maxres has already failed, and the result is
      // cached under the maxres key, so the pair is never requested again.
      const hq = res.status === 404 ? coverFreshness.youtubeHqFallback(url) : null;
      if (hq) {
        res = await guardedCoverFetch(hq, {
          headers: { 'User-Agent': UA },
          signal: controller.signal,
        });
      }
      if (!res.ok) return { error: `fetch failed: HTTP ${res.status}` };
      const contentType = (res.headers.get('content-type') || '').split(';')[0].trim();
      if (!contentType.startsWith('image/')) {
        return { error: `unexpected content-type: ${contentType || 'unknown'}` };
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_BYTES) return { error: 'image too large' };
      const dataUrl = `data:${contentType};base64,${buf.toString('base64')}`;
      // Persist (best-effort; tolerate failure).
      try {
        fs.mkdirSync(cacheDir, { recursive: true });
        const tmp = `${cacheFile}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, dataUrl);
        fs.renameSync(tmp, cacheFile);
        sweepCoverCache(); // bound the cache (no-op unless over cap) — DEEP-038
      } catch (writeErr) {
        log.warn('[media:cover] cache write failed:', writeErr.message);
      }
      const small = _smallCoverPayload(key, { buffer: buf, contentType });
      _recordCoverAlias(url, key);
      if (small) return { key, ...small };
      return { key, dataUrl };
    } catch (err) {
      const msg = err && err.name === 'AbortError' ? 'fetch timed out' : (err && err.message) || 'fetch failed';
      return { error: msg };
    } finally {
      clearTimeout(timer);
    }
  });

  // COMMENTS.LOAD (full-account) removed — no renderer/social caller
  ipcMain.handle(CHANNELS.COMMENTS.LOAD_PLATFORM, (event, accountId, platform) => {
    validateSender(event);
    validateAccountId(accountId);
    validatePlatform(platform);
    return store.loadCommentData(accountId, platform);
  });

  // COMMENTS.SCRAPE removed — no renderer/social caller

  // ---------------------------------------------------------------------------
  // CSV IMPORT — per-service stream-data import behind a native file dialog
  // (3.5 rewrite, Stage 2). The dialog needs BrowserWindow/dialog (main-only),
  // so these live here rather than in _registerV2Handlers. The parser/orchestrator
  // (electron/csv-import) is a Stage-2 stub that Stage 4 fleshes out.
  // ---------------------------------------------------------------------------

  // Open a native CSV picker, then build a preview (no DB writes). Returns
  // { ok:false, canceled:true } when the user dismisses the dialog.
  ipcMain.handle(CHANNELS.CSV_IMPORT.PICK_AND_PREVIEW, async (event, accountId, opts) => {
    validateSender(event);
    validateAccountId(accountId);
    let cleanOpts;
    try {
      cleanOpts = validateCsvImportOptions(opts);
    } catch (err) {
      return { error: err.message };
    }
    // BrowserWindow.fromWebContents can be null in test contexts — guard it.
    const win = BrowserWindow.fromWebContents(event.sender);
    const { filePaths, canceled } = await dialog.showOpenDialog(win, {
      title: 'Import streaming CSV',
      properties: ['openFile'],
      filters: [{ name: 'CSV Files', extensions: ['csv'] }],
    });
    if (canceled || !filePaths || filePaths.length === 0) return { ok: false, canceled: true };
    const [filePath] = filePaths;
    try {
      const { buildPreview } = require('./csv-import');
      return buildPreview(accountId, filePath, cleanOpts);
    } catch (err) {
      log.error('[csv-import] preview failed:', err.message);
      return { error: err.message };
    }
  });

  // Preview a CSV at a known path (no dialog). Used by tests/automation and any
  // renderer flow that already holds a path.
  ipcMain.handle(CHANNELS.CSV_IMPORT.PREVIEW_PATH, (event, accountId, filePath, opts) => {
    validateSender(event);
    validateAccountId(accountId);
    if (typeof filePath !== 'string' || !filePath) return { error: 'Invalid file path' };
    // Containment: a renderer-supplied path must sit under a known user file
    // location before we read it as CSV — blocks arbitrary local file reads
    // (/etc/passwd, ~/.ssh/id_rsa, …) while keeping Downloads/Documents/Desktop
    // imports working. (DEEP-005)
    // fix16: on the RESOLVED path, so a symlink cannot point outside. (r1-4)
    const realPath = _realPathUnderUserRoots(filePath);
    if (!realPath) {
      return { error: 'File path not allowed' };
    }
    let cleanOpts;
    try {
      cleanOpts = validateCsvImportOptions(opts);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { buildPreview } = require('./csv-import');
      return buildPreview(accountId, realPath, cleanOpts);
    } catch (err) {
      log.error('[csv-import] preview-path failed:', err.message);
      return { error: err.message };
    }
  });

  // Commit a previously-previewed import (identified by token). Serialized per
  // account so a create-release-then-write-points flow stays atomic.
  ipcMain.handle(CHANNELS.CSV_IMPORT.COMMIT, async (event, accountId, token, opts) => {
    validateSender(event);
    // PLAN-TEAM-SYNC (owner 2026-10-19): a STREAMING CSV import writes that
    // service's partition rows, so with the team lock live it runs under the
    // service lease (catch-up first, publish after) on every Mac, and a
    // streaming capturer's reader Mac may do it. A SubmitHub (pitching) CSV
    // writes the 'pitches' partition, so it takes the one pitches lease
    // (owner 2026-10-19). Other imports (YouTube) write base rows and keep
    // the reader refusal.
    const csvService = (() => { try { return require('./csv-import').tokenService(token); } catch (_) { return null; } })();
    const leased = !!csvService && _serviceLeaseRequiredFor(csvService);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal && !(leased && roRefusal.code === 'E_READER_READ_ONLY')) return _readerRefusalFor(CHANNELS.CSV_IMPORT.COMMIT, roRefusal);
    validateAccountId(accountId);
    if (typeof token !== 'string' && token !== null) return { error: 'Invalid import token' };
    let cleanOpts;
    try {
      cleanOpts = validateCsvImportOptions(opts);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { commitImport } = require('./csv-import');
      if (leased) {
        const { runUnderServiceLease } = require('./team/service-lease-run');
        const r = await runUnderServiceLease({
          service: csvService, accountId, label: 'import',
          commit: () => withLock(LOCK_RELEASES(accountId), () => commitImport(accountId, token, cleanOpts)),
        });
        return _leaseRunResult(r);
      }
      const direct = () => withLock(LOCK_RELEASES(accountId), () => commitImport(accountId, token, cleanOpts));
      return await (csvService ? _unleasedWrite(csvService, direct) : direct());
    } catch (err) {
      log.error('[csv-import] commit failed:', err.message);
      return { error: err.message };
    }
  });

  // SYNC_IMPORT handlers removed (2026-09-24 optimize-16 C2) — zero renderer callers.

  // ---------------------------------------------------------------------------
  // CAPTURE — in-app Capture Window (3.6). The host module owns the window,
  // CDP observation, DOM polls, the companion panel, and import. Handlers
  // here are thin: validate, delegate, never leak a password back out
  // (CREDS_STATUS returns only { available, saved, username }).
  // ---------------------------------------------------------------------------
  ipcMain.handle(CHANNELS.CAPTURE.OPEN, (event, accountId, platform, themeVars, opts) => {
    validateSender(event);
    // fix16: the window's own panel imports straight into travelling tables
    // (capture-host PANEL.IMPORT), so a reader never gets the window at all.
    const roRefusal = _ownerToolReaderRefusal();
    // PLAN-TEAM-SYNC: a streaming capturer's lease-gated for-Artists capture.
    if (roRefusal && !(roRefusal.code === 'E_READER_READ_ONLY' && _captureOpenReaderAllowed(platform))) {
      return _readerRefusalFor(CHANNELS.CAPTURE.OPEN, roRefusal);
    }
    validateAccountId(accountId);
    try {
      // 154-1 corrected 2026-08-31: this is the owner-driven For-Artists
      // capture window, not automated scraping. It remains available on the
      // desktop regardless of SA_ENABLE_COLLECTION. Its ToS guard and
      // read-only capture contract remain owned by capture-host.
      const cleanPlatform = validateCapturePlatform(platform);
      // Optional resolved-theme snapshot for the companion panel — sanitized
      // per key (allowlist + value grammar); never blocks the open.
      const cleanTheme = validateCaptureThemeVars(themeVars);
      // 1.9 C7: { resume } is a boolean and nothing else; anything else is
      // a plain open (which a held run then answers with E_HELD_EXISTS).
      const cleanOpts = { resume: !!(opts && typeof opts === 'object' && opts.resume === true) };
      const { openCapture } = require('./capture/capture-host');
      return openCapture(accountId, cleanPlatform, cleanTheme, cleanOpts);
    } catch (err) {
      log.error('[capture] open failed:', err.message);
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.CAPTURE.CLOSE, (event) => {
    validateSender(event);
    try {
      const { closeCapture } = require('./capture/capture-host');
      return closeCapture();
    } catch (err) {
      log.error('[capture] close failed:', err.message);
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.CAPTURE.STATUS_GET, (event) => {
    validateSender(event);
    try {
      const { getCaptureStatus } = require('./capture/capture-host');
      return getCaptureStatus();
    } catch (err) {
      log.error('[capture] status read failed:', err.message);
      return null;
    }
  });

  ipcMain.handle(CHANNELS.CAPTURE.IMPORT, async (event, payload) => {
    validateSender(event);
    // PLAN-TEAM-SYNC (owner 2026-10-19: the team may import streaming data):
    // a reader Mac may import the OPEN capture run when that run holds the
    // team lease; capture-host imports it inside lease.runCommit and publishes
    // it (catch-up already ran at open). Anything else keeps the reader refusal.
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal && !(roRefusal.code === 'E_READER_READ_ONLY' && _captureImportUnderLease())) {
      return _readerRefusalFor(CHANNELS.CAPTURE.IMPORT, roRefusal);
    }
    const runId = payload && typeof payload.runId === 'string' ? payload.runId : null;
    try {
      const { importCurrentRun } = require('./capture/capture-host');
      const imported = await importCurrentRun(runId);
      // 1.7 edition sync: a for-Artists capture import committed.
      if (imported && !imported.error) _notifyEditionDataChanged();
      return imported;
    } catch (err) {
      log.error('[capture] import failed:', err.message);
      return { error: err.message };
    }
  });

  // 1.9 C7: held runs. LIST reads local files only. SAVE imports a held run
  // with no window, allowed exactly where an import is (the reader guard, the
  // team lease via runUnderServiceLease inside capture-host). DISCARD removes
  // one local file and follows the guard of opening the capture tool.
  // R83: a held handler answers a throw with plain words and a code (the
  // capture host's own wording), never the exception's text.
  const _heldIpcRefusal = (code, wordsKey = code) => {
    let words = null;
    try { words = require('./capture/capture-host').HELD_WORDS[wordsKey] || null; } catch (_) { words = null; }
    return { ok: false, code, error: words || 'This unsaved run couldn’t be handled right now. Try again in a moment.' };
  };
  ipcMain.handle(CHANNELS.CAPTURE.HELD_LIST, (event) => {
    validateSender(event);
    try {
      const { listHeld } = require('./capture/capture-host');
      return listHeld();
    } catch (err) {
      log.error('[capture] held list failed:', err.message);
      return [];
    }
  });

  ipcMain.handle(CHANNELS.CAPTURE.HELD_SAVE, async (event, payload) => {
    validateSender(event);
    const platform = payload && typeof payload === 'object' ? payload.platform : null;
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal && !(roRefusal.code === 'E_READER_READ_ONLY' && _captureOpenReaderAllowed(platform))) {
      return _readerRefusalFor(CHANNELS.CAPTURE.HELD_SAVE, roRefusal);
    }
    const accountId = payload && payload.accountId;
    let cleanPlatform;
    try {
      validateAccountId(accountId);
      cleanPlatform = validateCapturePlatform(platform);
    } catch (_) {
      return _heldIpcRefusal('E_HELD_NONE');
    }
    try {
      const { saveHeldRun } = require('./capture/capture-host');
      const saved = await saveHeldRun({ accountId, platform: cleanPlatform });
      if (saved && saved.ok === true) _notifyEditionDataChanged();
      return saved;
    } catch (err) {
      // R83: plain words and a code, never the exception's text.
      log.error('[capture] held save failed:', err && err.message);
      return _heldIpcRefusal('E_HELD_SAVE_FAILED');
    }
  });

  ipcMain.handle(CHANNELS.CAPTURE.HELD_DISCARD, (event, payload) => {
    validateSender(event);
    const platform = payload && typeof payload === 'object' ? payload.platform : null;
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal && !(roRefusal.code === 'E_READER_READ_ONLY' && _captureOpenReaderAllowed(platform))) {
      return _readerRefusalFor(CHANNELS.CAPTURE.HELD_DISCARD, roRefusal);
    }
    const accountId = payload && payload.accountId;
    let cleanPlatform;
    try {
      validateAccountId(accountId);
      cleanPlatform = validateCapturePlatform(platform);
    } catch (_) {
      return _heldIpcRefusal('E_HELD_NONE');
    }
    try {
      const { discardHeld } = require('./capture/capture-host');
      return discardHeld({ accountId, platform: cleanPlatform });
    } catch (err) {
      // R83: plain words and a code, never the exception's text.
      log.error('[capture] held discard failed:', err && err.message);
      return _heldIpcRefusal('E_HELD_BUSY', 'DISCARD_FAILED');
    }
  });

  ipcMain.handle(CHANNELS.CAPTURE.CREDS_SAVE, async (event, payload) => {
    validateSender(event);
    try {
      const clean = validateCaptureCredsPayload(payload);
      const credHelper = require('./capture/credential-helper');
      await credHelper.saveCredentials(clean.platform, { username: clean.username, password: clean.password });
      return { ok: true };
    } catch (err) {
      // err.message is safe (no credential echo); code carries E_SECRETS_*.
      log.warn('[capture] creds save failed:', err.code || err.message);
      return { error: err.message, ...(err.code ? { code: err.code } : {}) };
    }
  });

  ipcMain.handle(CHANNELS.CAPTURE.CREDS_CLEAR, async (event, platform) => {
    validateSender(event);
    try {
      const cleanPlatform = validateCapturePlatform(platform);
      const credHelper = require('./capture/credential-helper');
      await credHelper.clearCredentials(cleanPlatform);
      return { ok: true };
    } catch (err) {
      log.warn('[capture] creds clear failed:', err.message);
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.CAPTURE.CREDS_STATUS, (event, platform) => {
    validateSender(event);
    try {
      const cleanPlatform = validateCapturePlatform(platform);
      const credHelper = require('./capture/credential-helper');
      return credHelper.getCredentialsStatus(cleanPlatform);
    } catch (err) {
      return { available: false, saved: false, username: null };
    }
  });

  // ---------------------------------------------------------------------------
  _registerV2Handlers();
  _registerCreativeHandlers();
  // optimize-16 w1c unit 1.9: the read-only 1.6 wave-1 channels (+ G-RT, G-AMB).
  _registerWave1ReadHandlers();
  // 1.9 F cross-data: the first-row read models (and one local write).
  _registerCrossDataReadHandlers();

  // WU-B11 — connections:* IPC namespace (TRACK-B §5).
  // Lazy-create the default secret store (encrypted safeStorage, not loaded at
  // module scope so tests that load this file without an Electron runtime still
  // work — the store is only materialised when a connections:* call arrives in
  // the real app).
  // THE SECOND SECRET-STORE HANDLE (FU-SY-6 verification round). The first is
  // `_syncSecretStore()` (:218), whose header states the R7 one-cloud-session
  // invariant in full. The short version for this site: `session-instance.js`
  // keys its single-cloud-session WeakMap on the store OBJECT, so this handle
  // must NEVER be passed to `getSharedCloudSession` — that would mint a second
  // authority over ('team','authSession') and put two unsynchronized writers on
  // the rotated refresh token. It is safe as it stands because it goes only to
  // `registerConnectionsHandlers` and to the controller's `secretStore`
  // argument (the controller takes its cloud session by injection), and because
  // `createSecretStore` caches nothing — every read decrypts from disk, so two
  // handles are two views of one file, not two states.
  let _secretStore = null;
  try { _secretStore = createSecretStore(); } catch (_) { /* unavailable outside Electron runtime */ }
  registerConnectionsHandlers({ ipcMain, CHANNELS, validateSender, secretStore: _secretStore });
  // 1.7 UI (unit U0b). Calendar, events, tasks and files are LOCAL_ONLY and
  // allowed on reader Macs (owner override 2026-10-01); only the history
  // import's commit / undo refuse there; history-handlers words that refusal
  // itself ('reader-mac', with the writer's name), so it has no
  // _READER_REFUSAL_SAYS entry. Every 1.7 write refuses first while the DB is
  // read-only or a restore runs (writeRefusal; the write channels are in
  // RESTORE_GATED_CHANNELS).
  const _v17WriteRefusal = () => _restoreRefusal();
  const _v17EditionStatus = () => {
    try { return (_editionHost && _editionHost.status()) || {}; } catch (_) { return {}; }
  };
  registerCalendarHandlers({
    ipcMain, CHANNELS, validateSender,
    deps: { writeRefusal: _v17WriteRefusal, isAllowedExternalUrl: _isAllowedExternalUrl },
  });
  // Files needs the U4 engine (electron/v17-services.js, initialised after the
  // DB opens; E_NOT_READY until then) and userData (drops inside it refuse).
  registerFilesHandlers({
    ipcMain, CHANNELS, validateSender,
    deps: {
      writeRefusal: _v17WriteRefusal,
      getFilesEngine: () => require('./v17-services').getFilesEngine(),
      userDataDir: () => app.getPath('userData'),
      actorName: () => require('./ipc/actor-name').v17ActorName(_v17EditionStatus()),
    },
  });
  registerHistoryHandlers({
    ipcMain, CHANNELS, validateSender,
    deps: {
      writeRefusal: _v17WriteRefusal,
      ownerToolReaderRefusal: () => _ownerToolReaderRefusal(),
      editionStatus: _v17EditionStatus,
    },
  });
  registerDigestHandlers({ ipcMain, CHANNELS, validateSender, deps: {} });
  // PLAN-TEAM-SYNC U8: read-only lease status for the renderer (main.js hands
  // the lease manager over with setTeamCaptureLeaseManager once it exists).
  registerTeamCaptureHandlers({ ipcMain, CHANNELS, validateSender, BrowserWindow });
  // Release 18 sync safety net: lane D's debug snapshot and Desktop diagnostics
  // (read-only snapshot; the send writes to the Desktop, uploads only on request).
  // The other channels answer { ok:false, code:'E_NOT_READY' } until their
  // implementations are injected.
  registerSyncDebugHandlers({
    ipcMain, CHANNELS, validateSender,
    deps: {
      writeRefusal: () => _restoreRefusal(),
      ...require('./ipc/sync-debug-handlers').makeSyncDebugImpl({ getHost: () => _getEditionSyncHost(), log }),
    },
  });
  registerSyncHealthHandlers({ ipcMain, CHANNELS, validateSender, deps: {} });
  registerSyncRestoreHandlers({
    ipcMain, CHANNELS, validateSender,
    deps: { writeRefusal: () => _restoreRefusal(), ...require('./v2/sync/safety-wiring').restoreImpl() },
  });
  registerSyncFlagsHandlers({ ipcMain, CHANNELS, validateSender, deps: {} });
  // R7: the controller receives THE shared cloud session rather than minting its
  // own. One instance now serves the controller, the sync token supplier and the
  // identity orchestrator, so a token refreshed on one of them is the token the
  // other two see — and there is still exactly one writer of the auth entry.
  const teamController = createTeamController({
    secretStore: _secretStore,
    app,
    deps: { cloudSession: _getSharedCloudSession() },
  });
  registerTeamHandlers({ ipcMain, CHANNELS, validateSender, teamController, BrowserWindow, app });
  _registerIdentityHandlers(teamController);
  // FU-SY-8 — the cloud team lifecycle, registered in LOCKSTEP with the identity
  // namespace it extends and behind the same master switch.
  _registerTeamCloudHandlers(teamController);

  // 1.7 edition sync: three invokes + reconcile on sign-in / sign-out. Nothing
  // starts here; main.js calls reconcileEditionSync() after the DB is up.
  _editionTeamController = teamController;
  ipcMain.handle(CHANNELS.SYNC.EDITION_STATUS, (event) => {
    validateSender(event);
    return _withConfirmedRole(_getEditionSyncHost().status());
  });
  ipcMain.handle(CHANNELS.SYNC.PUBLISH_NOW, async (event) => {
    validateSender(event);
    try { return await _getEditionSyncHost().publishNow(); }
    catch (err) { return { status: 'error', code: (err && err.code) || 'E_EDITION_PUBLISH', message: err && err.message }; }
  });
  ipcMain.handle(CHANNELS.SYNC.CHECK_NOW, async (event) => {
    validateSender(event);
    try { return await _getEditionSyncHost().checkNow(); }
    catch (err) { return { status: 'error', code: (err && err.code) || 'E_EDITION_CHECK', message: err && err.message }; }
  });
  // fix16 w-ipc: the reader's recovery choices. The host refuses while a sweep
  // or an apply runs and keeps a backup first; nothing is wiped here.
  ipcMain.handle(CHANNELS.SYNC.RELEASE_DEMOTION_HOLD, async (event, payload) => {
    validateSender(event);
    if (payload !== undefined && payload !== null) return _syncRecoveryResult({ ok: false, error: 'Invalid payload' });
    return _syncRecoveryCall((h) => h.releaseDemotionHold());
  });
  ipcMain.handle(CHANNELS.SYNC.RESET_PARTITION, async (event, payload) => {
    validateSender(event);
    let partition;
    try { partition = _validateResetPartitionPayload(payload); }
    catch (err) { return _syncRecoveryResult({ ok: false, error: err.message }); }
    return _syncRecoveryCall((h) => (typeof h.resetPartitionFromTeam === 'function'
      ? h.resetPartitionFromTeam(partition)
      : { ok: false, error: 'edition_sync_off' }));
  });
  // PLAN-TEAM-SYNC U9: "Publish streaming history to the team" (owner's Mac).
  // The renderer names only the mode; who may, what is sent and whether the
  // server is ready are decided in main (service-seed). Never rejects.
  ipcMain.handle(CHANNELS.SYNC.SEED_SERVICE_HISTORY, async (event, payload) => {
    validateSender(event);
    const mode = _validateSeedServicePayload(payload);
    if (!mode) return { ok: false, code: 'E_SEED_ARGS', message: 'Invalid payload' };
    const host = _editionHost;
    if (!host || typeof host.seedServiceHistory !== 'function') {
      return { ok: false, code: 'E_SEED_SYNC_OFF', message: require('./v2/sync/service-seed').refusalWords('E_SEED_SYNC_OFF') };
    }
    if (mode === 'run') await _ensureDeviceRegistration('publish');
    try { return await host.seedServiceHistory({ mode }); }
    catch (err) { return { ok: false, code: (err && err.code) || 'E_SEED_FAILED', message: require('./v2/sync/service-seed').refusalWords('E_SEED_FAILED') }; }
  });
  if (typeof teamController.onEvent === 'function') {
    teamController.onEvent((evt) => { if (evt && evt.type === 'status') void reconcileEditionSync(); });
    // Sign-out / left / removed: forget the remembered reader role (tools reader guard).
    teamController.onEvent((evt) => { if (evt && evt.type === 'status') _onTeamStatusForRole(evt.status); });
  }

  void require('./store/settings-store').migrateLegacyTeamSyncSettings().catch((err) => {
    log.error('[team] Failed to contain legacy sync settings:', err && err.message || err);
  });
  const ambientSync = createAmbientSync({
    controller: teamController,
    getSettings: () => store.loadSettings(),
    logger: log,
  });
  void ambientSync; // The retired transport stays constructed but inert: no boot, interval, or capture timers.

}

// Escape a value for CSV (with formula injection protection per OWASP)
function csvCell(val) {
  let s = String(val == null ? '' : val).replace(/"/g, '""');
  // Neutralize spreadsheet formula injection — prefix with a tab character
  if (s.length > 0 && /^[=+\-@\t\r]/.test(s)) {
    s = "'" + s;
  }
  return `"${s}"`;
}

// ---------------------------------------------------------------------------
// W5 — Export helpers (PDF + SpreadsheetML generator)
// ---------------------------------------------------------------------------

// Page number footer for every printed PDF (report, Present handout, guide).
const PDF_FOOTER_TEMPLATE = '<div style="width:100%;padding:0 0.5in;font-size:7pt;color:#9aa0a8;'
  + 'text-align:right;font-family:-apple-system,Helvetica,Arial,sans-serif">'
  + '<span class="pageNumber"></span> / <span class="totalPages"></span></div>';

// fix16 ipc-guard (ipc-surface-r1-5): the offscreen PDF page renders HTML the
// renderer built. printToPDF needs no JavaScript, and every document we print
// (report export, Present handout, Help guide) is self-contained: inline CSS,
// inline SVG, data: or sa-cover: images. So the page runs with JS off, in a
// sandbox, under a CSP that allows nothing else, and may not navigate or open
// windows. An unescaped value in that HTML can then neither run script nor
// reach the network or local files. (The regex in help-guide-pdf.js is no
// longer what keeps scripts out.)
// font-src allows file: because the summary export embeds the app's own
// Hanken Grotesk by file URL (report/summary.js fontFace). With JavaScript off
// and no network, reading a local font file cannot leak anything.
const PDF_PAGE_CSP = "default-src 'none'; img-src data: sa-cover:; style-src 'unsafe-inline'; font-src data: file:; base-uri 'none'; form-action 'none'";

/**
 * The HTML with the PDF page's CSP meta placed before anything the document
 * says: right after a leading doctype, else at offset 0. The HTML parser moves
 * a meta that comes before <html> into <head>, and no later comment or
 * attribute can swallow it (matching the first "<head" text could land inside
 * either). Every other http-equiv pragma (meta refresh, which CSP does not
 * cover, or a second CSP) is renamed away. Pure.
 */
function _withPdfCsp(html) {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${PDF_PAGE_CSP}">`;
  // No document pragma but ours survives: every http-equiv attribute name is
  // renamed, whatever its value says or how it is encoded (an attribute value
  // can be entity-encoded or hold a '>', an attribute name cannot). This turns
  // off meta refresh, which CSP does not cover, and any competing CSP meta.
  const src = String(html == null ? '' : html).replace(/http-equiv/gi, 'data-blocked-equiv');
  // Leading comments may precede the doctype; the meta must not, or the page
  // would drop into quirks mode. A comment ends where the HTML parser ends it
  // (fix16 mop-up ipc-surface-r1-5): at '<!-->' / '<!--->' (abrupt), at '--!>',
  // or at '-->'. Matching only '-->' let '<!-- x --!> <img ...> -->' place
  // markup before the meta. The comment body is tempered (it cannot run over a
  // terminator), so backtracking cannot stretch one comment across another's end.
  // Only HTML whitespace (tab, LF, FF, CR, space) may sit between them: JS \s
  // also accepts \v, U+00A0 and U+3000, which the parser treats as text, so
  // the doctype after them is ignored and a meta placed after it lands in
  // <body>, where a CSP meta is void (fix16 mop-up C2). If anything else comes
  // first, the match fails and the meta goes at offset 0.
  const doctype = /^[\t\n\f\r ]*(?:<!--(?:-?>|(?!-?>)(?:(?!--!?>)[\s\S])*--!?>)[\t\n\f\r ]*)*<!doctype[^>]*>/i.exec(src);
  const at = doctype ? doctype[0].length : 0;
  return src.slice(0, at) + meta + src.slice(at);
}

/**
 * Generate a PDF from a self-contained HTML string using an offscreen
 * BrowserWindow. Resolves when the file is written; rejects on failure.
 *
 * @param {string} html           - Full self-contained HTML document
 * @param {string} destPath       - Absolute output file path
 * @param {BrowserWindow|null} _  - Caller's BrowserWindow (unused; provided for context)
 */
async function _generatePdf(html, destPath, _callerWin) {
  const { BrowserWindow: BW } = require('electron');
  // Write HTML to a temp file so we can loadURL() it — avoids the 2 MB data:
  // URL hard limit in some Chromium builds.
  const os = require('os');
  const tmpHtml = path.join(os.tmpdir(), `sa-export-${Date.now()}.html`);
  fs.writeFileSync(tmpHtml, _withPdfCsp(html), { encoding: 'utf8', mode: 0o600 });
  const pageUrl = `file://${tmpHtml.replace(/\\/g, '/')}`;

  const win = new BW({
    show: false,
    width: 1200,
    height: 1600,
    webPreferences: {
      offscreen: true,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      javascript: false,
    },
  });
  // The page stays on the one file it was given.
  win.webContents.on('will-navigate', (e) => { e.preventDefault(); });
  win.webContents.on('will-redirect', (e) => { e.preventDefault(); });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  try {
    await new Promise((resolve, reject) => {
      win.webContents.once('did-finish-load', resolve);
      win.webContents.once('did-fail-load', (_, __, errorDesc) => reject(new Error(errorDesc || 'Page load failed')));
      win.loadURL(pageUrl);
    });

    const buf = await win.webContents.printToPDF({
      printBackground: true,
      pageSize: 'Letter',
      margins: { marginType: 'custom', top: 0.5, bottom: 0.5, left: 0.5, right: 0.5 },
      // The documents flow across sheets now (no per-sheet folio in the html),
      // so the page number is the printer's own footer: small, grey, right.
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: PDF_FOOTER_TEMPLATE,
    });
    fs.writeFileSync(destPath, buf);
  } finally {
    // Always destroy the offscreen window and clean up the temp file.
    if (!win.isDestroyed()) win.destroy();
    try { fs.unlinkSync(tmpHtml); } catch (_) { /* best-effort */ }
  }
}

// ---------------------------------------------------------------------------
// OOXML .xlsx builder — real ZIP + OOXML (item 2). No new npm dependencies.
//
// An .xlsx file is a ZIP archive containing a set of XML files. Excel requires:
//   [Content_Types].xml, _rels/.rels, xl/workbook.xml,
//   xl/_rels/workbook.xml.rels, xl/worksheets/sheet{N}.xml, xl/styles.xml
//
// We implement a minimal ZIP writer that produces STORED (no-compression)
// entries. Stored entries are valid ZIP and Excel accepts them. This avoids
// needing zlib/inflate and keeps the implementation self-contained (~70 lines).
//
// Formula-injection protection: same guard as the old SpreadsheetML writer —
// any string cell starting with = + - @ is prefixed with a leading apostrophe
// (quotePrefix style in OOXML also forces literal interpretation).
// ---------------------------------------------------------------------------

/** CRC-32 table (standard ZIP CRC32). Pre-computed, ~1 KB. */
const _CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c;
  }
  return t;
})();

function _crc32(buf) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) crc = _CRC32_TABLE[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

/** Write a little-endian 16-bit uint into buf at offset. */
function _w16(buf, off, v) { buf[off] = v & 0xFF; buf[off + 1] = (v >>> 8) & 0xFF; }
/** Write a little-endian 32-bit uint into buf at offset. */
function _w32(buf, off, v) { buf[off] = v & 0xFF; buf[off + 1] = (v >>> 8) & 0xFF; buf[off + 2] = (v >>> 16) & 0xFF; buf[off + 3] = (v >>> 24) & 0xFF; }

/**
 * Build a minimal ZIP archive with STORED entries from an array of
 * { name: string, data: Buffer } file descriptors. Returns a Buffer.
 */
function _buildZip(files) {
  const entries = []; // { localOffset, nameBytes, dataBytes, crc32 }

  const parts = [];
  let offset = 0;

  for (const f of files) {
    const nameBytes = Buffer.from(f.name, 'utf8');
    const dataBytes = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, 'utf8');
    const crc = _crc32(dataBytes);
    const localHeader = Buffer.alloc(30 + nameBytes.length);
    _w32(localHeader, 0, 0x04034B50); // local file header signature
    _w16(localHeader, 4, 20);         // version needed: 2.0
    _w16(localHeader, 6, 0x0800);     // flags: UTF-8 file names
    _w16(localHeader, 8, 0);          // compression: STORED
    _w16(localHeader, 10, 0); _w16(localHeader, 12, 0); // mod time/date (zeroed)
    _w32(localHeader, 14, crc);
    _w32(localHeader, 18, dataBytes.length); // compressed size
    _w32(localHeader, 22, dataBytes.length); // uncompressed size
    _w16(localHeader, 26, nameBytes.length);
    _w16(localHeader, 28, 0); // extra field length
    nameBytes.copy(localHeader, 30);
    entries.push({ localOffset: offset, nameBytes, dataBytes, crc });
    parts.push(localHeader, dataBytes);
    offset += localHeader.length + dataBytes.length;
  }

  // Central directory
  const cdParts = [];
  let cdOffset = offset;
  for (const e of entries) {
    const cd = Buffer.alloc(46 + e.nameBytes.length);
    _w32(cd, 0, 0x02014B50); // central directory file header signature
    _w16(cd, 4, 20); _w16(cd, 6, 20); // version made by / needed
    _w16(cd, 8, 0x0800);   // flags: UTF-8
    _w16(cd, 10, 0);        // STORED
    _w16(cd, 12, 0); _w16(cd, 14, 0); // time/date
    _w32(cd, 16, e.crc);
    _w32(cd, 20, e.dataBytes.length);
    _w32(cd, 24, e.dataBytes.length);
    _w16(cd, 28, e.nameBytes.length);
    _w16(cd, 30, 0); _w16(cd, 32, 0); _w16(cd, 34, 0); // extra/comment/disk
    _w16(cd, 36, 0); _w32(cd, 38, 0); // attrs
    _w32(cd, 42, e.localOffset);
    e.nameBytes.copy(cd, 46);
    cdParts.push(cd);
    offset += cd.length;
  }
  const cdSize = offset - cdOffset;

  // End of central directory record
  const eocd = Buffer.alloc(22);
  _w32(eocd, 0, 0x06054B50);
  _w16(eocd, 4, 0); _w16(eocd, 6, 0);
  _w16(eocd, 8, entries.length);
  _w16(eocd, 10, entries.length);
  _w32(eocd, 12, cdSize);
  _w32(eocd, 16, cdOffset);
  _w16(eocd, 20, 0); // comment length

  return Buffer.concat([...parts, ...cdParts, eocd]);
}

/** XML-escape for OOXML text/attribute content. */
function _xe(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Column index (0-based) → A…Z, AA…ZZ letter notation.
function _colLetter(n) {
  let s = '';
  let i = n;
  do {
    s = String.fromCharCode(65 + (i % 26)) + s;
    i = Math.floor(i / 26) - 1;
  } while (i >= 0);
  return s;
}

const _FORMULA_START_RE = /^[=+\-@\t\r]/;

/**
 * Build a real OOXML .xlsx workbook from an array of sheets.
 * Replaces _buildSpreadsheetML — no SpreadsheetML-2003 XML, no corruption
 * warning in modern Excel / macOS Numbers.
 *
 * @param {Array<{ name: string, rows: Array<Array<string|number>> }>} sheets
 * @returns {Buffer} — valid .xlsx (ZIP) buffer
 */
function _buildSpreadsheetML(sheets) {
  // Keep the old name so existing callers (SAVE + COPY_LINK) need no change.
  const safeSheets = (sheets || []).filter((s) => s && s.name);

  // [Content_Types].xml
  const sheetContentTypes = safeSheets.map((_, i) =>
    `  <Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
  ).join('\n');
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
${sheetContentTypes}
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  // _rels/.rels
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  // xl/workbook.xml
  const sheetElements = safeSheets.map((s, i) =>
    `  <sheet name="${_xe(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
  ).join('\n');
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
${sheetElements}
  </sheets>
</workbook>`;

  // xl/_rels/workbook.xml.rels
  const sheetRels = safeSheets.map((_, i) =>
    `  <Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
  ).join('\n');
  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${sheetRels}
</Relationships>`;

  // xl/styles.xml — minimal: one font, one fill, one border, two cellXfs (normal + bold header).
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/></font>
  </fonts>
  <fills count="2">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
  </fills>
  <borders count="1">
    <border><left/><right/><top/><bottom/><diagonal/></border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0"/>
  </cellXfs>
</styleSheet>`;

  // xl/worksheets/sheet{N}.xml — one per sheet
  const sheetXmls = safeSheets.map((sheet) => {
    const rowXml = (sheet.rows || []).map((row, rowIdx) => {
      const cellXml = (row || []).map((cell, colIdx) => {
        const addr = `${_colLetter(colIdx)}${rowIdx + 1}`;
        if (cell === null || cell === undefined || cell === '') {
          return `<c r="${addr}" t="inlineStr"><is><t/></is></c>`;
        }
        if (typeof cell === 'number') {
          if (!Number.isFinite(cell)) return `<c r="${addr}" t="inlineStr"><is><t/></is></c>`;
          return `<c r="${addr}"><v>${cell}</v></c>`;
        }
        const s = String(cell);
        // Formula-injection: force string type with quoted prefix so Excel
        // renders the cell as literal text (quotePrefix=1 in OOXML).
        const isFormula = _FORMULA_START_RE.test(s);
        const safeS = isFormula ? `'${s}` : s;
        const qp = isFormula ? ' s="1"' : '';
        return `<c r="${addr}"${qp} t="inlineStr"><is><t>${_xe(safeS)}</t></is></c>`;
      }).join('');
      return `<row r="${rowIdx + 1}">${cellXml}</row>`;
    }).join('\n');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
${rowXml}
  </sheetData>
</worksheet>`;
  });

  // Assemble ZIP
  const files = [
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rels },
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRels },
    { name: 'xl/styles.xml', data: styles },
    ...sheetXmls.map((xml, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: xml })),
  ];
  return _buildZip(files);
}

// ---------------------------------------------------------------------------
// V2 — SQLite read models
// Handlers are read-only. Lazy require() keeps them decoupled from bootstrap
// order (registerIpcHandlers runs before bootstrapDb in main.js).
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// IDENTITY — the in-app cloud identity namespace (U1)
//
// The orchestration itself lives in `electron/identity/**`; this is only the IPC
// skin over it. Handlers follow the ORG house pattern exactly: `validateSender`
// on the first line, payload validation in a try/catch that returns
// `{ error, code }` rather than throwing across the boundary, a lazy require of
// the module, and a fresh read model on the way out.
//
// EVERY RETURN IS TOKEN-FREE. The orchestrator's `describe()` is built by
// copying named fields off the cloud session's already-redacted `describe()` and
// off the identity entry, which cannot hold a credential — the store refuses one
// on write. There is no path from a handler here to a token.
// ---------------------------------------------------------------------------

let _identityOrchestratorCache = null;

// The Mac's own name ("Alec's MacBook Pro"), so the team's device list tells
// Macs apart. Read once; falls back to the host name without ".local".
let _computerNameCache;
function _computerName() {
  if (_computerNameCache !== undefined) return _computerNameCache;
  let name = null;
  try {
    if (process.platform === 'darwin') {
      name = String(require('child_process').execFileSync('/usr/sbin/scutil', ['--get', 'ComputerName'], { timeout: 2000 }) || '').trim() || null;
    }
  } catch (_) { name = null; }
  if (!name) {
    try { name = String(require('os').hostname() || '').replace(/\.local$/i, '').trim() || null; } catch (_) { name = null; }
  }
  _computerNameCache = name;
  return name;
}

// Best-effort: register this Mac's signing key, name and version with the team
// server (see identity orchestrator ensureDeviceRegistration). Never throws.
let _deviceRegistrationOkAt = 0;
async function _ensureDeviceRegistration(reason) {
  try {
    if (!_inappSyncEnabled()) return null;
    // Once confirmed, re-check at most every 10 minutes (status events re-run
    // the sync reconcile often); a publish always re-checks.
    if (reason !== 'publish' && Date.now() - _deviceRegistrationOkAt < 10 * 60 * 1000) return null;
    const res = await _getIdentityOrchestrator(_editionTeamController).ensureDeviceRegistration();
    if (res && res.ok) _deviceRegistrationOkAt = Date.now();
    if (res && res.changed) log.info(`[identity] device registration refreshed (${reason}); key registered: ${!!res.keyRegistered}`);
    return res;
  } catch (err) {
    log.warn(`[identity] device registration check failed (${reason}):`, (err && (err.code || err.message)) || err);
    return null;
  }
}

function _getIdentityOrchestrator(teamController = null) {
  // FU-SY-6 GATE 4a — the structural fence for electron/identity/**. A disabled
  // device never CONSTRUCTS an orchestrator, so no identity module is loaded,
  // no cloud RPC client is minted and no identity entry can be written. The
  // handler wrapper below refuses first so the envelope is honest; this throw is
  // what holds for any other caller.
  if (!_inappSyncEnabled()) throw _inappSyncDisabledError();
  if (_identityOrchestratorCache) return _identityOrchestratorCache;
  const { createIdentityOrchestrator } = require('./identity');
  const { makeAccessTokenSupplier } = require('./cloud/session-instance');
  const secretStore = _syncSecretStore();
  const cloudSession = _getSharedCloudSession();
  _identityOrchestratorCache = createIdentityOrchestrator({
    secretStore,
    settingsStore: store,
    deviceKeyStore: require('./store/device-key-store'),
    cloudSession,
    describeConfig: () => {
      try { return require('./team/relay-config').describeRelayConfig(); } catch (_) { return null; }
    },
    // THE SAME SUPPLIER THE SYNC ENGINE USES, over the SAME session (R7). Two
    // suppliers would be two answers to "which token is current", which is the
    // shape of the defect this unit exists to close.
    getAccessToken: makeAccessTokenSupplier(cloudSession, { secretStore }),
    teamController,
    appVersion: (() => { try { return app.getVersion(); } catch (_) { return null; } })(),
    computerName: _computerName,
    // fix16 sync-role / w-ipc (edition-read-r2-1): the outgoing writer publishes
    // what it holds before the move, and the edition host re-asks its role after.
    beforeWriterChange: () => (_editionHost ? _editionHost.publishBeforeHandoff() : _HANDOFF_SYNC_OFF),
    afterWriterChange: () => (_editionHost ? (_editionHost.afterWriterChange || _editionHost.refreshRole).call(_editionHost) : null),
    log,
  });
  return _identityOrchestratorCache;
}

// fix16 w-ipc: SYNC.RESET_PARTITION names one edition partition, exactly.
const _RESET_PARTITION_RE = /^artist:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function _validateResetPartitionPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Invalid payload: expected { partition }');
  const keys = Object.keys(payload);
  if (keys.length !== 1 || keys[0] !== 'partition') throw new Error('Invalid payload: expected { partition }');
  const p = payload.partition;
  if (typeof p !== 'string' || (p !== 'org' && !_RESET_PARTITION_RE.test(p))) throw new Error('Invalid partition');
  return p;
}

/** PLAN-TEAM-SYNC U9: { mode: 'plan' | 'run' | 'progress' } exactly -> the mode, else null. */
const _SEED_MODES = Object.freeze(['plan', 'run', 'progress']);
function _validateSeedServicePayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const keys = Object.keys(payload);
  if (keys.length !== 1 || keys[0] !== 'mode') return null;
  return typeof payload.mode === 'string' && _SEED_MODES.includes(payload.mode) ? payload.mode : null;
}

/** The { ok, error, backupPath } envelope both recovery channels answer. */
function _syncRecoveryResult(res) {
  const r = res && typeof res === 'object' ? res : {};
  const out = {
    ok: r.ok === true,
    error: r.ok === true ? null : (typeof r.error === 'string' && r.error) || (typeof r.reason === 'string' && r.reason) || (typeof r.code === 'string' && r.code) || 'failed',
    backupPath: typeof r.backupPath === 'string' && r.backupPath ? r.backupPath : null,
  };
  if (typeof r.code === 'string' && r.code) out.code = r.code;
  if (typeof r.released === 'boolean') out.released = r.released;
  return out;
}

/**
 * fix16 w-ipc (critic F1): true while anything else may be writing the rows a
 * release / reset would replace: a sweep or capture (scrape gate), a restore,
 * or a database left read-only by a failed update. Fails closed.
 */
function _editionRecoveryBusy(gate = scrapeGate) {
  try {
    if (typeof gate.isAnyScrapeActive !== 'function') return true;
    if (gate.isAnyScrapeActive()) return true;
  } catch (_) { return true; }
  return !!_restoreRefusal();
}

async function _syncRecoveryCall(fn, host = _editionHost, busy = _editionRecoveryBusy) {
  if (!host) return _syncRecoveryResult({ ok: false, error: 'edition_sync_off' });
  let isBusy = true;
  try { isBusy = !!busy(); } catch (_) { isBusy = true; }
  if (isBusy) return _syncRecoveryResult({ ok: false, error: 'E_SYNC_BUSY', code: 'E_SYNC_BUSY' });
  try { return _syncRecoveryResult(await fn(host)); }
  catch (err) { return _syncRecoveryResult({ ok: false, error: (err && err.message) || 'failed', code: err && err.code }); }
}

/**
 * FU-BOOT: the edition status carries the last server-confirmed role
 * (electron/shared/edition-confirmed-role.js, strict: only a clean file
 * counts), so the renderer's owner-data gate knows a reader Mac before the
 * live role arrives (booting, offline, relay asleep). Read-only; never throws.
 */
function _withConfirmedRole(status, userDataDir = (() => { try { return app.getPath('userData'); } catch (_) { return null; } })()) {
  const add = (s) => {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return s;
    let confirmedRole = null;
    try { confirmedRole = require('./shared/edition-confirmed-role').readConfirmedRole(userDataDir); } catch (_) { confirmedRole = null; }
    return { ...s, confirmedRole };
  };
  return status && typeof status.then === 'function' ? status.then(add) : add(status);
}

/** Writer-change hooks over the edition host (no-ops while edition sync is off). */
const _HANDOFF_SYNC_OFF = Object.freeze({ status: 'skipped', reason: 'edition_sync_off' });
function _editionBeforeWriterChange(host = _editionHost) {
  if (!host || typeof host.publishBeforeHandoff !== 'function') return null;
  return host.publishBeforeHandoff();
}
function _editionAfterWriterChange(host = _editionHost) {
  if (!host) return null;
  if (typeof host.afterWriterChange === 'function') return host.afterWriterChange();
  return typeof host.refreshRole === 'function' ? host.refreshRole() : null;
}

/**
 * fix16 w-ipc: TEAM_CLOUD.DEVICE_SET_WRITER moves the writer through the team
 * orchestrator, not the identity one, so it runs the same two hooks here, each
 * bounded at 45 s. A hook that fails or hangs never blocks the move, but the
 * publish outcome is logged and returned (critic F2):
 *   -> { res, handoffPublish: { status: 'ok'|'skipped'|'error'|'timeout', code? } }
 */
async function _withWriterChangeHooks(arg, move, { before = _editionBeforeWriterChange, after = _editionAfterWriterChange, timeoutMs = 45 * 1000 } = {}) {
  const { boundedWriterHook } = require('./identity/orchestrator');
  const handoffPublish = (await boundedWriterHook(() => {
    const r = before();
    return r == null ? _HANDOFF_SYNC_OFF : r;
  }, arg, timeoutMs, { log, label: 'publish before hand-off' })) || _HANDOFF_SYNC_OFF;
  const res = await move();
  await boundedWriterHook(() => after(), undefined, timeoutMs, { log, label: 'role refresh after hand-off' });
  return { res, handoffPublish };
}

// Test seam — the orchestrator memoizes the app's stores, so a test process that
// registers handlers twice must be able to start clean.
function _resetIdentityOrchestratorForTests() {
  _identityOrchestratorCache = null;
  _lastSyncOutcome = null;
}

/**
 * Record ONE `v2:sync:runOnce` attempt as the latest outcome (terra r2).
 *
 * Called from every path the channel can take, success and failure alike, and
 * always BEFORE the post-sync sweep. Never throws: the record is bookkeeping for
 * an irreversible decision made later, and a bookkeeping failure must not turn a
 * completed sync into an error response.
 *
 * The wiring is resolved HERE rather than taken from the summary. `runOnce()`
 * reports `orgId` but not `installId`, and the install id is the devices-row key
 * the cloud's writer authority is actually keyed on — so binding to the summary
 * alone would leave a re-established identity able to spend the old one's proof.
 */
function _recordSyncOutcome({ summary = null, error = null } = {}) {
  try {
    const { recordSyncOutcome } = require('./identity/sync-verdict');
    const wiring = (() => {
      try { return _resolveSyncIdentity(_syncSecretStore()); } catch (_) { return null; }
    })();
    _lastSyncOutcome = recordSyncOutcome({ summary, error, wiring });
  } catch (err) {
    // Fail CLOSED: an outcome that could not be recorded must not read as the
    // previous (possibly green) one.
    _lastSyncOutcome = null;
    log.error('[sync] recording the run outcome failed:', err && err.message);
  }
}

/**
 * Sweep the superseded legacy pairing entry after a sync cycle, if that cycle
 * earned it. The orchestrator judges the recorded outcome; this only delivers it.
 *
 * Reads `_lastSyncOutcome` rather than taking a summary argument, so there is
 * exactly one thing that can be judged and it is the one the migrate channel
 * judges too. A second parameter here would be a second answer to "what is the
 * evidence", which is the shape of the defect this seam already had once.
 *
 * Deliberately uses the ALREADY-BUILT orchestrator and never constructs one:
 * `_getIdentityOrchestrator` memoizes on first call, and the identity channels
 * pass the team controller that the sign-in chain needs. Building it from here —
 * where no controller is in scope — would poison that memo with a `null`
 * controller and quietly break sign-in. No orchestrator yet means no identity
 * has been established in this process, which means there is nothing to
 * finalize.
 */
async function _finalizeLegacyAfterSync() {
  if (!_identityOrchestratorCache) return;
  try {
    await _identityOrchestratorCache.finalizeLegacyMigration({ syncOutcome: _lastSyncOutcome });
  } catch (err) {
    log.error('[identity] legacy sweep after sync failed:', err && err.message);
  }
}

// ---------------------------------------------------------------------------
// U2 (internal-alpha campaign §4-U2) — one sync cycle body, shared by the
// renderer-invoked v2:sync:runOnce handler AND the after-scrape cadence
// below. Factored out so both callers get the exact same
// record-before-sweep discipline (see the comments this function inherits
// from the handler it was extracted from) rather than two copies that could
// drift. Never throws — every path returns either the driver's summary or a
// typed `{ error }` envelope, matching the driver's own "failures are data"
// contract.
// ---------------------------------------------------------------------------
async function _performSyncRunOnce() {
  // EVERY ATTEMPT OVERWRITES THE RECORD (terra r2). The failure paths record
  // too — that is the whole point: a run that could not be composed, or that
  // rejected outright, must invalidate the previous proof rather than leave a
  // stale green one standing for `identity:migrate` to spend.
  // FU-SY-6 GATE 2 — the cycle body. Checked BEFORE the driver so the refusal
  // names the switch instead of blaming the database, and RECORDED as a failed
  // outcome: `identity:migrate` spends `_lastSyncOutcome` to delete the legacy
  // pairing secret, so a disabled run must INVALIDATE any previously-recorded
  // green proof rather than leave it standing and spendable.
  if (!_inappSyncEnabled()) {
    // The evidence is INVALIDATED, and it is invalidated WITHOUT calling
    // `_recordSyncOutcome`. That helper resolves the sync wiring, which reaches
    // electron/v2/sync/sync-identity.js and electron/identity/** — modules a
    // disabled device must not run at all. Assigning null says the true thing
    // more simply than any record could: a device whose sync is switched off
    // has NO proof of a green cycle, so any previously-recorded green one stops
    // being spendable by `identity:migrate` the moment the switch goes off.
    _lastSyncOutcome = null;
    return _inappSyncDisabledEnvelope();
  }

  let summary;
  try {
    const driver = _getSyncDriver(_syncSecretStore());
    if (!driver) {
      _recordSyncOutcome({ error: Object.assign(new Error('Database unavailable'), { code: 'E_SYNC_DB_UNAVAILABLE' }) });
      return { error: 'Database unavailable' };
    }
    summary = await driver.runOnce();
  } catch (err) {
    _recordSyncOutcome({ error: err });
    log.error('[sync] runOnce failed:', err.message);
    return { error: err.message };
  }

  // RECORDED BEFORE THE SWEEP, deliberately. The sweep reads the record, so
  // recording afterwards would have it judge the PREVIOUS attempt — the same
  // one-cycle-stale evidence this ordering exists to prevent.
  _recordSyncOutcome({ summary });

  // THE APP'S POST-SYNC PATH (R6). A green cycle is the evidence the legacy
  // sweep has been waiting for, so it is attempted right here rather than
  // left to a control the owner might never press. Best-effort by design:
  // this channel's contract is the run summary, and a sweep that could not
  // happen must never turn a successful sync into an error.
  await _finalizeLegacyAfterSync();
  return summary;
}

// THE ONE IN-FLIGHT GATE for the sync cycle, process-wide (luna r1 F1).
// EVERY caller goes through it — the renderer's "Sync now" (`v2:sync:runOnce`,
// via `.run()`) and ALL THREE scrape-completion seams (SCRAPE.RUN_ALL's
// `finally`, SCRAPE.REFRESH's `finally`, and the scheduled daily sweep's
// completion in main.js — every one via `.trigger()`) — so a manual press can
// never overlap a cadence cycle and vice versa. `makeCoalescedTrigger` is the
// dependency-free gate shape (electron/sync-cadence.js); `_performSyncRunOnce`
// is this file's own cycle body, so every caller runs the identical
// record/sweep discipline.
//
// The U1 outcome-recording invariant survives because the gate never invokes
// the body for a call it coalesces or joins: only an ATTEMPT that actually
// runs reaches `_recordSyncOutcome`.
//
// A FUTURE CALLER MUST USE THIS GATE, not `_performSyncRunOnce` directly.
const _syncRunGate = makeCoalescedTrigger(_performSyncRunOnce);

// ---------------------------------------------------------------------------
// 1.7 EDITION SYNC (PLAN-SYNC-1.7). The host owns the service lifecycle; with
// settings.editionSync absent/false NOTHING here constructs a relay, a timer or a
// request (see electron/v2/sync/edition-sync-host.js).
// ---------------------------------------------------------------------------
let _editionHost = null;
let _editionTeamController = null;

function _broadcastEditionChanged() {
  // Every heartbeat / role change lands here: remember a server-confirmed role.
  try { if (_editionHost) _rememberConfirmedRole((_editionHost.status() || {}).role, undefined, { answeredAtMs: _serverAnsweredAtMs(_editionHost.status()) }); } catch (_) { /* never blocks the broadcast */ }
  try {
    const { BrowserWindow: BW } = require('electron');
    const wins = (BW && typeof BW.getAllWindows === 'function') ? BW.getAllWindows() : [];
    for (const win of wins) {
      if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) continue;
      if (win.webContents && typeof win.webContents.send === 'function') {
        win.webContents.send(CHANNELS.SYNC.EDITION_CHANGED, { at: Date.now() });
      }
    }
  } catch (_) { /* no window to tell */ }
}

function _teamStatusSafe() {
  try { return (_editionTeamController && _editionTeamController.getStatus()) || {}; } catch (_) { return {}; }
}

function _buildEditionSyncService(hooks) {
  const { createEditionSyncService } = require('./v2/sync/edition-sync-service');
  const { makeEditionRelay } = require('./v2/sync/edition-relay');
  const { describeRelayConfig } = require('./team/relay-config');
  const { readDeviceIdentity } = require('./team/identity');
  const { resolveSyncWiring } = require('./v2/sync/sync-identity');
  const v2db = require('./v2/db');
  const { app: electronApp } = require('electron');
  const secretStore = _syncSecretStore();
  const relay = makeEditionRelay({
    config: describeRelayConfig(),
    getAccessToken: _syncTokenSupplier(secretStore),
  });
  const getIdentity = async () => {
    const w = _resolveSyncIdentity(secretStore) || {};
    // No isWriter here (sync verifier D1): the controller's evidenceWriter is
    // only filled on the legacy sync failure path. The service takes the role
    // from the server's device_touch answer (0008 SYNC-17) and treats an
    // unknown standing as 'off'.
    return {
      signedIn: !!w.orgId && !!w.installId,
      orgId: w.orgId,
      installId: w.installId,
    };
  };
  // PLAN-TEAM-SYNC: the capture lock rides THIS service's relay and identity
  // (one shared cloud session): connected after start, torn down before stop
  // (sign-out, sharing off). A pass-through with SA_TEAM_CAPTURE off.
  const service = _teamCaptureWiring().wrapService(createEditionSyncService({
    relay,
    getIdentity,
    getSigningKey: async () => {
      const id = require('./store/device-key-store').getIdentity();
      return id && id.signPrivPkcs8;
    },
    sourceDbPath: v2db.getDatabasePath(),
    getDb: () => v2db.getDb(),
    userDataDir: electronApp.getPath('userData'),
    getAccounts: () => store.loadAccounts(),
    getSettings: () => store.loadSettings(),
    // Writer display names for readers (devices.device_label via the org roster).
    listDevices: () => _getIdentityOrchestrator(_editionTeamController).listOrgDevices(),
    // PLAN-TEAM-SYNC §5.3b: a partition an owner reorganisation on this Mac
    // still holds (its bundle being shared or confirmed) is never applied over,
    // and never published on its own by the base publisher.
    isPendingLocal: (partition) => require('./team/bundle-run').journalCovers(partition),
    isBaseHeld: (partition) => require('./team/bundle-run').journalCovers(partition),
    // A local write is active (so an equal-seq head whose hash differs is NOT
    // re-applied over it) while the bundle journal holds the partition or a
    // lease of this Mac is live.
    localWriteActive: (partition) => {
      try {
        if (require('./team/bundle-run').journalCovers(partition)) return true;
        const l = require('./capture/team-capture').teamConfig().lease;
        if (l && ((typeof l.current === 'function' && l.current()) || (typeof l.setHeld === 'function' && l.setHeld()))) return true;
        return false;
      } catch (_) { return true; }
    },
    onApplied: hooks && hooks.onApplied,
    // Release 18 lanes H + F: each beat also feeds the health report and the daily cross-check.
    onHeartbeat: (st) => {
      if (hooks && typeof hooks.onHeartbeat === 'function') { try { hooks.onHeartbeat(st); } catch (_) { /* ignore */ } }
      require('./v2/sync/safety-wiring').onHeartbeat(st);
    },
    onPublished: hooks && hooks.onPublished,
    // Release 18 lane F1 (late-bound, reduce-only): the team's switches can
    // pause sharing on this Mac or tighten the shrink / hold checks, never loosen them.
    pauseGate: () => require('./v2/sync/safety-wiring').pauseGate(),
    shrinkPolicy: () => require('./v2/sync/safety-wiring').shrinkPolicy(),
    verify: require('./v2/sync/safety-wiring').verifyOptions,
    // Release 18 sync safety net (late-bound: attach() below runs after the
    // service exists). One "Before team update" copy per receive cycle; heads
    // the person undid by restoring one are not applied again on their own.
    beforeApply: (x) => require('./v2/sync/safety-wiring').beforeApply(x),
    isDeclined: (serverKey, seq, sha256) => require('./v2/sync/safety-wiring').isDeclined(serverKey, seq, sha256),
    log,
  }), { relay, getContext: getIdentity });
  // Release 18 sync safety net seam: best-effort, never fails the build.
  try {
    require('./v2/sync/safety-wiring').attach({
      relay, getIdentity, service, userDataDir: electronApp.getPath('userData'), log,
      dbPath: () => v2db.getDatabasePath(),
      listDevices: () => _getIdentityOrchestrator(_editionTeamController).listOrgDevices(),
    });
  } catch (_) { /* the safety net is optional */ }
  return service;
}

let _teamCaptureWiringInstance = null;
function _teamCaptureWiring() {
  if (_teamCaptureWiringInstance) return _teamCaptureWiringInstance;
  const { createTeamCaptureWiring } = require('./team/team-capture-wiring');
  _teamCaptureWiringInstance = createTeamCaptureWiring({
    teamCapture: require('./capture/team-capture'),
    handlers: require('./ipc/team-capture-handlers'),
    captureHost: () => require('./capture/capture-host'),
    bundleDeps: _bundleDeps,
    log,
  });
  return _teamCaptureWiringInstance;
}

/**
 * CAPTURE.OPEN on a reader Mac: a for-Artists STREAMING capture is allowed
 * while the team capture lock applies (SA_TEAM_CAPTURE + SA_SERVICE_EDITIONS,
 * a lease manager connected): the capture runs under a server lease that only
 * a streaming-capturer role (owner / admin / manager, 0012
 * user_can_capture_streaming) can take, its import is caught up and shared as
 * a service edition. Everything else keeps the reader refusal.
 */
function _serviceLeaseRequiredFor(service) {
  try { return require('./team/service-lease-run').leaseRequiredFor(service); } catch (_) { return false; }
}

/** True while the open capture window is a leased (team) streaming run. */
function _captureImportUnderLease() {
  try { return require('./capture/capture-host').hasTeamRun() === true; } catch (_) { return false; }
}

// Owner ruling 2026-10-19: pitches are TEAM work. With the team lock live a
// manual pitch write (add, status change, playlist-size refresh) runs under the
// one 'pitches' lease (catch-up first, publish after) on every Mac, and a
// streaming-capturer reader may do it. Flag off: exactly as before.
function _pitchWriteLeased() { return _serviceLeaseRequiredFor('pitches'); }

// Sync-wire fix round 3: an unleased write of a locked service (the main
// computer before the team cutover) is counted while it runs, so the cutover
// waits for it instead of recording the switch under it (team-capture
// runUnleasedWrite). A synchronous write stays synchronous.
function _unleasedWrite(service, fn) {
  let tc = null;
  try { tc = require('./capture/team-capture'); } catch (_) { tc = null; }
  if (!tc || typeof tc.runUnleasedWrite !== 'function') return fn();
  return tc.runUnleasedWrite(service, fn);
}

/** Resolves once the main computer is not recording the team cutover (at once almost always). */
async function _unleasedSettled() {
  try {
    const tc = require('./capture/team-capture');
    if (typeof tc.unleasedHeld === 'function' && tc.unleasedHeld()) await tc.whenUnleasedSettled();
  } catch (_) { /* decide as before */ }
}

/** A runUnderServiceLease result in the IPC shape (value + shared, or { error, code }; review F1: an unshared write is undone and comes back as { error, code }). */
function _leaseRunResult(r) {
  if (!r.ok) return { error: r.error, code: r.code, ...(r.holder ? { holder: r.holder } : {}) };
  const out = r.value && typeof r.value === 'object' ? { ...r.value } : r.value;
  if (r.team && out && typeof out === 'object') {
    out.shared = r.shared === true;
    if (r.shareError) out.shareError = r.shareError;
  }
  return out;
}

async function _pitchTeamWrite(accountId, label, commit) {
  const { runUnderServiceLease } = require('./team/service-lease-run');
  return _leaseRunResult(await runUnderServiceLease({ service: 'pitches', accountId, label, commit }));
}

// Coordinator follow-up 2026-10-19: owner-only tools that write SERVICE or
// pitch rows. With the team lock live, a tool whose write lands in ONE
// partition (one service x one artist) runs under that service's lease
// (catch-up first, publish after; a held lock refuses with the holder's name).
// Flag off or lock not live: exactly as before.
async function _ownerToolUnderLease({ service, accountId, label, extraScopes = [] }, write) {
  if (!service || !accountId) return write();
  await _unleasedSettled();
  if (!_serviceLeaseRequiredFor(service)) return _unleasedWrite(service, write);
  const { runUnderServiceLease } = require('./team/service-lease-run');
  return _leaseRunResult(await runUnderServiceLease({ service, accountId, label, extraScopes, commit: write }));
}

/**
 * PLAN-TEAM-SYNC §5.3b (server first): a tool whose ONE transaction changes
 * several partitions (two artists, or several services) reaches the team as
 * ONE bundle (team/bundle-run): every touched service locked ('reorganise'),
 * caught up, the REAL tool run on a private working copy (database + these
 * files), every affected edition built from the copy and moved in one
 * bundle_commit -- and only then the tool run again on this Mac's live data.
 * Refused: the copy is deleted; nothing here ever changed. An answer that
 * never came keeps the copy and confirms it when back online. Flag off or
 * lock not live: exactly as before.
 */
function _accountNameOf(id) {
  try {
    const a = (require('./store/accounts-store').loadAccounts().accounts || []).find((x) => x && x.id === id);
    return a ? (a.name || a.displayName || null) : null;
  } catch (_) { return null; }
}

/**
 * Review 8 F1: the ONE deps object every team/bundle-run call uses (the settle
 * tick through the wiring and every owner tool): the tool's replay, the
 * per-artist quiesce and the live-change notice. bundle-run refuses to run or
 * settle without them, so no path can fall back to a half-applied merge.
 */
function _bundleDeps() {
  return {
    nameOf: _accountNameOf,
    replay: require('./team/owner-tools').REPLAY,
    // Review 9 F1: every per-artist lock was taken up front by
    // team/owner-tool-lock (the tool's artists + the pending bundle's, in one
    // sorted acquisition): this only checks they are held, never takes one.
    quiesce: (ids, fn) => require('./team/owner-tool-lock').quiesceHeld(ids, fn),
    onApplied: () => _notifyEditionDataChanged(),
  };
}

// `quiesced`: the artists the caller already holds quiesced (default: every
// lock team/owner-tool-lock holds for this tool -- its own artists and the
// pending bundle's), so an earlier bundle settled first never takes a lock.
async function _ownerToolUnderLeases({ accountIds, label, tool = null, args = null, quiesced = null }, write) {
  await _unleasedSettled();
  if (!_serviceLeaseRequiredFor('pitches')) return _unleasedWrite('pitches', write);
  const ids = (accountIds || []).filter((a) => typeof a === 'string' && a);
  const { runBundle } = require('./team/bundle-run');
  const r = await runBundle({
    accountIds: ids, label, tool, args, commit: () => write(), files: { copyTo: require('./team/owner-tools').copyFiles },
    quiesced: Array.isArray(quiesced) ? quiesced : require('./team/owner-tool-lock').heldIds(),
  }, _bundleDeps());
  if (!r.ok) return { ok: false, error: r.error, code: r.code, ...(r.holder ? { holder: r.holder } : {}), ...(r.nothingChanged ? { nothingChanged: true } : {}), ...(r.share ? { share: r.share } : {}) };
  if (!r.team) return r.value;
  const out = r.value && typeof r.value === 'object' ? { ...r.value } : r.value;
  if (out && typeof out === 'object' && out.ok === true) {
    out.shared = r.share === 'shared';
    out.share = r.share;
    // Not on this Mac yet: it appears once the team confirms it.
    if (r.share === 'unknown') {
      out.applied = false;
      // Not on this Mac yet: Undo is offered only once it is (review 8 F2).
      delete out.undoToken;
      out.undoable = false;
      if (r.applyFailed) out.applyFailed = true;
      if (r.code) out.shareCode = r.code;
    }
    if (r.noUndo) { out.undoable = false; delete out.undoToken; }
    if (r.words) out.shareWords = r.words;
    if (r.shareError) out.shareError = r.shareError;
  }
  return out;
}

/** The artist whose rows a pitch-delete undo token restores (one artist per delete), or null. */
function _pitchRestoreAccount(undoToken) {
  try {
    const db = require('./v2/db/index').getDb();
    const row = db.prepare("SELECT old_value FROM data_change_log WHERE change = ? AND table_name = 'pitch_submissions' ORDER BY id LIMIT 1")
      .get(`tool_pitch_delete:${undoToken}`);
    const v = row ? JSON.parse(row.old_value) : null;
    return v && typeof v.account_id === 'string' ? v.account_id : null;
  } catch (_) { return null; }
}

function _captureOpenReaderAllowed(platform, teamCapture = null) {
  try {
    const tc = teamCapture || require('./capture/team-capture');
    // A reader may open only while the lock is actually connected (review F3:
    // the lock applies without it, and capture-host then refuses).
    return !!tc.teamConfig().lease && tc.teamLockApplies(String(platform || '').toLowerCase());
  } catch (_) { return false; }
}

// 1.8.4 collector mode (verifier fix, 2026-11-20).
//
// (a) On the collector Mac (switched on by the persisted SETTING, not the
// dev/test override) only the scheduled sweep and "Run sweep now" collect. The
// manual scrape paths (SCRAPE.REFRESH, SCRAPE.RUN_ALL, V2.POST_DETAIL_REFRESH)
// stay refused exactly as on every other installed Mac: turning the switch on
// must not open them. A switch that cannot be read refuses. Subtracts only.
const COLLECTOR_MANUAL_REFUSED = 'E_COLLECTOR_MANUAL_OFF';
const COLLECTOR_MANUAL_WORDS = 'On the collector Mac, collection runs only on the schedule. '
  + 'To collect now, use Run sweep now in Settings › Connections & keys › Collector Mac.';
function _collectorManualRefusal() {
  let source = 'setting';
  try { source = collectionSwitch.collectionSource(); } catch (_) { source = 'setting'; }
  if (source !== 'setting') return null;
  return { ok: false, success: false, code: COLLECTOR_MANUAL_REFUSED, error: COLLECTOR_MANUAL_WORDS };
}

// (b) Who may switch a Mac to collector: owner, admin or manager (the
// renderer's screens/settings/scope.js WRITER_ROLES, and the server's
// streaming roles). Main enforces it too, from the org roles of this launch's
// last identity:memberships answer (the Settings screen reads it; no request is
// added here). Only the role in the ACTIVE team counts (identity:describe
// orgId — the team this Mac collects for), so a manager of some other team is
// not enough. With no active team known, no role counts. Unknown roles refuse
// turning it ON; turning it off is always allowed. Fails closed.
const COLLECTOR_ENABLE_ROLES = Object.freeze(['owner', 'admin', 'manager']);
let _membershipRoles = null; // null = not read in this launch
function _noteMembershipRoles(memberships, activeOrgId = null) {
  if (!Array.isArray(memberships)) return;
  const org = typeof activeOrgId === 'string' && activeOrgId ? activeOrgId : null;
  _membershipRoles = memberships
    .filter((m) => org !== null && m && m.orgId === org)
    .map((m) => (typeof m.role === 'string' ? m.role.trim().toLowerCase() : null))
    .filter(Boolean);
}
function _collectorModeRoleRefusal(sanitized, loadCurrent = () => store.loadSettings()) {
  if (!sanitized || typeof sanitized !== 'object' || sanitized.collectorMode !== true) return null;
  let already = false;
  try { already = (loadCurrent() || {}).collectorMode === true; } catch (_) { already = false; }
  if (already) return null;
  const roles = _membershipRoles;
  if (Array.isArray(roles) && roles.some((r) => COLLECTOR_ENABLE_ROLES.includes(r))) return null;
  return {
    success: false,
    code: 'E_COLLECTOR_ROLE',
    error: Array.isArray(roles) && roles.length
      ? 'Only an owner, admin or manager can make their Mac the collector.'
      : 'Fanmetrics could not read your team role. Open Settings › Account and check you are signed in to the team this Mac collects for, then try again.',
  };
}

// 1.6 B5 Tools reader guard: the owner-data tools (v2:tools:* / v2:fixes:*)
// change the evidence store, which a READER Mac only ever receives from the
// writer. The role is the edition sync host's SERVER-derived one. It reads
// 'off' until the first server answer, so the last server-confirmed role is
// remembered in <userData>/edition-last-role.json (atomic write): an offline,
// booting or paused reader stays read-only. A Mac with no sync history (no
// file) and a confirmed writer are allowed. Never creates the host.
const EDITION_LAST_ROLE_FILE = 'edition-last-role.json';
function _editionLastRolePath() {
  try { return path.join(app.getPath('userData'), EDITION_LAST_ROLE_FILE); } catch (_) { return null; }
}
// fix16 sync-role (roles-welcome-r2-2): fail CLOSED. A file that exists but
// cannot be read as a role (half-written, empty, garbage) means 'reader': the
// guard never turns a reader into a writer. A leading BOM is tolerated.
function _readLastConfirmedRole(file = _editionLastRolePath()) {
  if (!file) return null;
  try {
    if (!fs.existsSync(file)) return null;
  } catch (_) {
    return 'reader';
  }
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return o && (o.role === 'reader' || o.role === 'writer') ? o.role : 'reader';
  } catch (_) {
    return 'reader';
  }
}
// 1.8.4 collector mode: `at` is "last heard from the server", so the collector
// gate can refuse a stale 'writer' (electron/shared/edition-confirmed-role.js
// collectorWriterVerdict). It is the edition heartbeat's lastOkAt — the time
// of the last REAL server answer — never the time of a heartbeat attempt: an
// offline, paused or failing beat keeps the old standing (and so the old role)
// but must not make the role look freshly confirmed. An unchanged role is
// re-stamped only when that answer is at least ROLE_RESTAMP_MS newer.
const ROLE_RESTAMP_MS = 6 * 60 * 60 * 1000;
function _roleStampMs(file) {
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const at = o && typeof o.at === 'string' ? Date.parse(o.at) : NaN;
    return Number.isFinite(at) ? at : null;
  } catch (_) {
    return null;
  }
}
/** The edition host's last real server answer (heartbeat lastOkAt) in ms, or null. */
function _serverAnsweredAtMs(st) {
  const hb = st && st.heartbeat && typeof st.heartbeat === 'object' ? st.heartbeat : null;
  const ms = hb && typeof hb.lastOkAt === 'string' ? Date.parse(hb.lastOkAt) : NaN;
  return Number.isFinite(ms) ? ms : null;
}
function _rememberConfirmedRole(role, file = _editionLastRolePath(), { answeredAtMs = null } = {}) {
  if (!file || (role !== 'reader' && role !== 'writer')) return;
  const answered = Number.isFinite(answeredAtMs) && answeredAtMs <= Date.now() + 60000;
  if (answered) {
    try { require('./shared/edition-confirmed-role').noteLiveRole(role, answeredAtMs); } catch (_) { /* in-memory note only */ }
  }
  if (_readLastConfirmedRole(file) === role) {
    if (!answered) return;
    const prev = _roleStampMs(file);
    if (prev !== null && answeredAtMs - prev < ROLE_RESTAMP_MS) return;
  }
  try {
    const { atomicWriteSync } = require('./atomic-write');
    // Without a server answer time the role is remembered (the reader guard
    // needs it) but carries no stamp, so the collector gate treats it as stale.
    atomicWriteSync(file, JSON.stringify(answered ? { role, at: new Date(answeredAtMs).toISOString() } : { role }));
  } catch (err) {
    log.warn('[tools] could not remember the edition role:', err && err.message);
  }
}
// The remembered role is forgotten when this Mac stops being a team member
// on purpose: sign-out, leaving / removal from the org, or the owner turning
// "Share numbers with the team" (settings.editionSync) off.
function _forgetConfirmedRole(file = _editionLastRolePath()) {
  // The in-memory live note goes too: a collector that signed out, left the
  // team or switched sharing off must not keep passing the writer gate for the
  // rest of the launch on a server answer from before.
  try { require('./shared/edition-confirmed-role').forgetLiveRole(); } catch (_) { /* in-memory only */ }
  if (!file) return;
  try { fs.rmSync(file, { force: true }); } catch (err) { log.warn('[tools] could not clear the edition role:', err && err.message); }
}
/**
 * Team status event → forget the role on sign-out or on explicit revocation
 * evidence only (membership_revoked / device_revoked). The unresolved states
 * (not_member, membership_inactive, seat_missing, device_not_enrolled,
 * identity_unresolved, anything unknown) keep it: a seat lapse or a relay that
 * cannot answer at boot never turns a reader into a writer (roles-welcome-r2-2).
 */
function _onTeamStatusForRole(status, file = _editionLastRolePath()) {
  if (!status || typeof status !== 'object') return false;
  const signedOut = status.authState === 'signed-out';
  const { identityStateVerdict, IDENTITY_VERDICT } = require('./team/identity-state');
  const revoked = typeof status.identityState === 'string'
    && identityStateVerdict(status.identityState) === IDENTITY_VERDICT.REVOKED;
  if (!signedOut && !revoked) return false;
  _forgetConfirmedRole(file);
  return true;
}
/** settings patch → forget the role when editionSync is switched off. */
function _onSettingsPatchForRole(patch, file = _editionLastRolePath()) {
  if (!patch || patch.editionSync !== false) return false;
  _forgetConfirmedRole(file);
  return true;
}

// fix16 ipc-guard: every IPC channel whose handler writes a travelling table
// (electron/v2/sync/edition-tables.js TRAVEL_ARTIST / TRAVEL_ORG), with the
// tables it writes. On a reader the next edition replaces those tables, so a
// local write would show wrong numbers until it silently vanishes (or orphans a
// locally created artist). Each of these handlers calls _ownerToolReaderRefusal()
// first, after validateSender. tests/fix16-ipc-guard-reader-writes.test.js calls
// every channel here as a reader, and fails when a handler that loads a
// travel-table write model is neither listed here nor named as reader-local.
const TRAVEL_WRITE_CHANNELS = Object.freeze({
  [CHANNELS.ACCOUNTS.ADD]: ['accounts', 'account_platforms', 'personas'],
  [CHANNELS.ACCOUNTS.UPDATE]: ['accounts', 'account_platforms', 'personas'],
  [CHANNELS.ACCOUNTS.REMOVE]: ['accounts', 'account_platforms', 'posts', 'daily_snapshots'],
  [CHANNELS.ACCOUNTS.DELETE_PLATFORM]: ['account_platforms', 'posts', 'post_metric_points', 'daily_snapshots', 'post_group_overrides', 'post_release_links', 'chart_hidden_spans'],
  [CHANNELS.SETUP.IMPORT]: ['accounts', 'account_platforms'],
  [CHANNELS.WORKSPACE_TRANSFER.IMPORT]: ['accounts', 'posts', 'releases'],
  [CHANNELS.CSV_IMPORT.COMMIT]: ['releases', 'release_metric_points', 'stream_imports'],
  [CHANNELS.CAPTURE.IMPORT]: ['account_window_stats', 'audience_geo', 'release_metric_points'],
  // The capture window's panel imports through capture-host PANEL.IMPORT
  // (ipcMain.on, not this file), so opening the window is the gate.
  [CHANNELS.CAPTURE.OPEN]: ['account_window_stats', 'audience_geo', 'release_metric_points'],
  // 1.9 C7: a held run saves through the same import as CAPTURE.IMPORT.
  [CHANNELS.CAPTURE.HELD_SAVE]: ['account_window_stats', 'audience_geo', 'release_metric_points'],
  // Discard writes no table; it is listed because it shares OPEN's guard.
  [CHANNELS.CAPTURE.HELD_DISCARD]: ['account_window_stats', 'audience_geo', 'release_metric_points'],
  [CHANNELS.V2.PLAYLISTING_UPDATE_STATUS]: ['pitch_submissions', 'pitch_status_events'],
  [CHANNELS.V2.PLAYLISTING_ADD_PITCH]: ['pitch_submissions'],
  [CHANNELS.V2.PLAYLIST_FOLLOWERS_REFRESH]: ['playlist_follower_snapshots'],
  [CHANNELS.PERSONAS.CREATE]: ['personas'],
  [CHANNELS.PERSONAS.UPDATE]: ['personas'],
  [CHANNELS.PERSONAS.DELETE]: ['personas', 'account_platforms'],
  [CHANNELS.PERSONAS.ASSIGN_PLATFORM]: ['account_platforms'],
  [CHANNELS.DISCOGRAPHY.UPLOAD_ARTWORK]: ['releases'],
  [CHANNELS.ORG.IDENTITY_SET]: ['organizations'],
  [CHANNELS.ORG.AVATAR_PICK]: ['organizations'],
  [CHANNELS.V2.RELEASE_GROUP_CREATE]: ['releases', 'release_tracks'],
  [CHANNELS.V2.RELEASE_GROUP_DISSOLVE]: ['releases', 'release_tracks'],
  [CHANNELS.V2.COVER_FIND_NOW]: ['releases'],
  [CHANNELS.V2.COVER_REJECT]: ['releases'],
  [CHANNELS.V2.COVER_APPLY_SUGGESTED]: ['releases'],
  [CHANNELS.V2.FIXES_DELETE_RELEASES]: ['releases', 'release_tracks', 'deleted_releases'],
  [CHANNELS.V2.FIXES_DELETE_PITCH_ROWS]: ['pitch_submissions'],
  [CHANNELS.V2.FIXES_REASSIGN_PITCH_ROWS]: ['pitch_submissions'],
  [CHANNELS.V2.FIXES_RESTORE_PITCH_ROWS]: ['pitch_submissions'],
  [CHANNELS.V2.TOOLS_CORRECT_NUMBER]: ['corrections'],
  [CHANNELS.V2.TOOLS_UNDO_CORRECTION]: ['corrections'],
  [CHANNELS.V2.TOOLS_MERGE_ARTISTS]: ['accounts', 'account_platforms', 'posts', 'releases'],
  [CHANNELS.V2.TOOLS_MOVE_ACCOUNT]: ['account_platforms', 'posts', 'daily_snapshots'],
  [CHANNELS.V2.TOOLS_UNDO_ARTIST_TOOL]: ['accounts', 'account_platforms', 'posts', 'releases'],
  [CHANNELS.MILESTONES.CREATE]: ['milestones'],
  [CHANNELS.MILESTONES.DELETE]: ['milestones'],
  [CHANNELS.RELEASE_WINDOWS.SET]: ['release_windows'],
  [CHANNELS.RELEASE_WINDOWS.CLEAR]: ['release_windows'],
  [CHANNELS.HIDDEN_SPANS.HIDE]: ['chart_hidden_spans'],
  [CHANNELS.HIDDEN_SPANS.SHOW]: ['chart_hidden_spans'],
  [CHANNELS.POST_GROUPS.CREATE]: ['post_group_overrides'],
  [CHANNELS.POST_GROUPS.SPLIT]: ['post_group_overrides'],
  [CHANNELS.POST_GROUPS.UNDO]: ['post_group_overrides'],
  [CHANNELS.POST_GROUPS.RESTORE]: ['post_group_overrides'],
  [CHANNELS.ATTRIBUTION.SCAN]: ['post_release_links'],
  [CHANNELS.ATTRIBUTION.LINK]: ['post_release_links'],
  [CHANNELS.ATTRIBUTION.UNDO]: ['post_release_links'],
  // Collection lands rows in travelling tables too, and a reader is
  // collection-off (docs/PLAN-SYNC-1.7.md): the next edition replaces them.
  [CHANNELS.SCRAPE.REFRESH]: ['posts', 'post_metric_points', 'daily_snapshots'],
  [CHANNELS.SCRAPE.RUN_ALL]: ['posts', 'post_metric_points', 'daily_snapshots'],
  [CHANNELS.SCRAPE.RUN_SWEEP_NOW]: ['posts', 'post_metric_points', 'daily_snapshots'],
  [CHANNELS.V2.POST_DETAIL_REFRESH]: ['posts', 'post_metric_points'],
});

// fix16 w-ipc: owner-data writes outside the reader guard that still refuse
// while a restore runs (the guarded ones refuse through _ownerToolReaderRefusal).
const RESTORE_GATED_CHANNELS = Object.freeze([
  CHANNELS.GOALS.CREATE,
  CHANNELS.GOALS.ARCHIVE,
  CHANNELS.INVESTIGATIONS.SAVE,
  CHANNELS.INVESTIGATIONS.RENAME,
  CHANNELS.INVESTIGATIONS.DELETE,
  CHANNELS.REPORT_COMPOSITIONS.SAVE,
  CHANNELS.REPORT_COMPOSITIONS.UPDATE,
  CHANNELS.REPORT_COMPOSITIONS.RENAME,
  CHANNELS.REPORT_COMPOSITIONS.DELETE,
  CHANNELS.JOURNAL.CREATE,
  CHANNELS.JOURNAL.UPDATE,
  CHANNELS.JOURNAL.DELETE,
  CHANNELS.V2.NOTIFICATIONS_ACK,
  CHANNELS.V2.NOTIFICATIONS_ACK_ALL,
  CHANNELS.V2.ACTIVITY_ACK,
  CHANNELS.V2.ACTIVITY_ACK_ALL_FAILED,
  CHANNELS.V2.HEALTH_ACK_EVENTS,
  CHANNELS.ANALYTICS.CONFIRM_ROUNDED,
  // critic F5: export_history rows and the manual sync press write SQLite too.
  CHANNELS.EXPORT.SAVE,
  CHANNELS.EXPORT.COPY_LINK,
  CHANNELS.EXPORT.OPEN,
  CHANNELS.V2.SYNC_RUN_ONCE,
  // 1.7 (U0b): every data-changing calendar / events / tasks / files / history
  // channel; each module registers them through _wrap.js write().
  ..._calendarWriteChannels(CHANNELS),
  ..._filesWriteChannels(CHANNELS),
  ..._historyWriteChannels(CHANNELS),
]);

// What the refusal says, in the action's own words. A channel not named here
// gets the generic sentence.
const _READER_REFUSAL_SAYS = (() => {
  const by = (sentence, chans) => chans.map((c) => [c, sentence]);
  return Object.freeze(Object.fromEntries([
    ...by('Collecting happens on the writer Mac.', [CHANNELS.SCRAPE.REFRESH, CHANNELS.SCRAPE.RUN_ALL, CHANNELS.SCRAPE.RUN_SWEEP_NOW, CHANNELS.V2.POST_DETAIL_REFRESH, CHANNELS.V2.PLAYLIST_FOLLOWERS_REFRESH]),
    ...by('Captures are made on the writer Mac.', [CHANNELS.CAPTURE.OPEN, CHANNELS.CAPTURE.HELD_DISCARD]),
    ...by('Imports happen on the writer Mac.', [CHANNELS.SETUP.IMPORT, CHANNELS.WORKSPACE_TRANSFER.IMPORT, CHANNELS.CSV_IMPORT.COMMIT, CHANNELS.CAPTURE.IMPORT, CHANNELS.CAPTURE.HELD_SAVE]),
    ...by('Artists and accounts are changed on the writer Mac.', [CHANNELS.ACCOUNTS.ADD, CHANNELS.ACCOUNTS.UPDATE, CHANNELS.ACCOUNTS.REMOVE, CHANNELS.ACCOUNTS.DELETE_PLATFORM, CHANNELS.PERSONAS.CREATE, CHANNELS.PERSONAS.UPDATE, CHANNELS.PERSONAS.DELETE, CHANNELS.PERSONAS.ASSIGN_PLATFORM]),
    ...by('Posts are grouped on the writer Mac.', [CHANNELS.POST_GROUPS.CREATE, CHANNELS.POST_GROUPS.SPLIT, CHANNELS.POST_GROUPS.UNDO, CHANNELS.POST_GROUPS.RESTORE]),
    ...by('Posts are linked to releases on the writer Mac.', [CHANNELS.ATTRIBUTION.SCAN, CHANNELS.ATTRIBUTION.LINK, CHANNELS.ATTRIBUTION.UNDO]),
    ...by('Milestones are changed on the writer Mac.', [CHANNELS.MILESTONES.CREATE, CHANNELS.MILESTONES.DELETE]),
    ...by('Release windows are set on the writer Mac.', [CHANNELS.RELEASE_WINDOWS.SET, CHANNELS.RELEASE_WINDOWS.CLEAR]),
    ...by('Chart days are hidden on the writer Mac.', [CHANNELS.HIDDEN_SPANS.HIDE, CHANNELS.HIDDEN_SPANS.SHOW]),
    ...by('Pitches are logged on the writer Mac.', [CHANNELS.V2.PLAYLISTING_UPDATE_STATUS, CHANNELS.V2.PLAYLISTING_ADD_PITCH]),
    ...by('Releases and covers are changed on the writer Mac.', [CHANNELS.DISCOGRAPHY.UPLOAD_ARTWORK, CHANNELS.V2.RELEASE_GROUP_CREATE, CHANNELS.V2.RELEASE_GROUP_DISSOLVE, CHANNELS.V2.COVER_FIND_NOW, CHANNELS.V2.COVER_REJECT, CHANNELS.V2.COVER_APPLY_SUGGESTED]),
    ...by('The organization is changed on the writer Mac.', [CHANNELS.ORG.IDENTITY_SET, CHANNELS.ORG.AVATAR_PICK]),
    ...by('Releases and pitch rows are fixed on the writer Mac.', [CHANNELS.V2.FIXES_DELETE_RELEASES, CHANNELS.V2.FIXES_DELETE_PITCH_ROWS, CHANNELS.V2.FIXES_REASSIGN_PITCH_ROWS, CHANNELS.V2.FIXES_RESTORE_PITCH_ROWS]),
    ...by('Numbers are corrected on the writer Mac.', [CHANNELS.V2.TOOLS_CORRECT_NUMBER, CHANNELS.V2.TOOLS_UNDO_CORRECTION]),
    ...by('Artists are merged and moved on the writer Mac.', [CHANNELS.V2.TOOLS_MERGE_ARTISTS, CHANNELS.V2.TOOLS_MOVE_ACCOUNT, CHANNELS.V2.TOOLS_UNDO_ARTIST_TOOL]),
    // 1.7 (U0b): files, events, tasks and calendar are allowed on reader Macs
    // (owner override 2026-10-01). The history import's reader refusal is
    // worded by electron/ipc/history-handlers.js (with the writer's name).
  ]));
})();

/** The reader refusal, worded for this channel (same code and shape). */
function _readerRefusalFor(channel, refusal) {
  const says = _READER_REFUSAL_SAYS[channel];
  if (!refusal || !says || refusal.code !== 'E_READER_READ_ONLY') return refusal;
  return { ...refusal, error: `This Mac receives the team’s data from the writer Mac. ${says}` };
}

/**
 * The remembered role as the guard must see it: a file that exists but does not
 * clearly say 'writer' (empty, cut short, BOM-prefixed, unknown role) counts as
 * 'reader'. The file only exists after the server confirmed a role, so a damaged
 * one means "was in a team, role unknown" and the guard fails closed. A writer
 * heals it on its next server answer (_rememberConfirmedRole rewrites it).
 */
function _guardRememberedRole(file) {
  const role = _readLastConfirmedRole(file);
  if (role) return role;
  try {
    if (!file || !fs.existsSync(file)) return null;
    const o = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return o && o.role === 'writer' ? 'writer' : 'reader';
  } catch (_) {
    return 'reader';
  }
}

// merge-move-r2-7: with no remembered role, a Mac that shares numbers with the
// team (settings.editionSync) or has received editions (edition_reader_state
// rows, which survive the paths that delete the role file) is treated as a
// reader until the server says otherwise. Critic C3: never a lock-out. Received
// rows count only while the team's editions could still land here: not after
// sharing was switched off, and not while signed out (the edition host runs
// only with editionSync on AND a session). Signed out, the Mac is local-only,
// which is also what the renderer's collect role shows (writer, forgotten).
function _editionReaderSignals() {
  let editionSync = false;
  let sharingOff = false;
  try {
    const st = store.loadSettings() || {};
    editionSync = st.editionSync === true;
    sharingOff = st.editionSync === false;
  } catch (_) { editionSync = false; sharingOff = false; }
  const signedOut = _teamStatusSafe().authState === 'signed-out';
  let received = false;
  try {
    const db = require('./v2/db').getDb();
    received = !!(db && db.prepare('SELECT 1 FROM edition_reader_state LIMIT 1').get());
  } catch (_) { received = false; }
  return { editionSync, sharingOff, signedOut, received };
}

// merge-move-r2-7 (revision 3): an owner tool allowed over received rows marks
// them; the next time this Mac is a reader, the edition service holds the
// team's editions (with a backup) until the user chooses the team's data, then
// re-applies them in full, so the local edit never mixes with the team's data.
function _markLocalEditsOverReceived() {
  try {
    // The snapshot of received rows (taken on the first tool of a spell) lets
    // the re-join reset give rows a merge or move took elsewhere back to the team.
    // No database, no snapshot: the edit is refused (fail closed, critic C6).
    let db = null;
    try { db = require('./v2/db').getDb(); } catch (_) { db = null; }
    if (!db) return false;
    return require('./v2/sync/edition-sync-service').markLocalEditsOverReceived(app.getPath('userData'), { db });
  } catch (_) { return false; }
}

/**
 * fix16 w-ipc (merge-move-r2-3): quiesce two artists, always taking the two
 * per-artist locks in the same (sorted) order, so a merge A->B and a move B->A
 * that start together can never each hold one lock and wait on the other.
 * Equal or missing ids take one lock (a chain never waits on itself).
 */
function _quiesceAccountsInOrder(a, b, fn, gate = null) {
  const { withAccountQuiesced } = gate || require('./scrape-gate');
  const ids = [...new Set([a, b].filter((x) => x != null && x !== ''))]
    .sort((x, y) => (String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0));
  if (ids.length === 0) return fn();
  if (ids.length === 1) return withAccountQuiesced(ids[0], fn);
  return withAccountQuiesced(ids[0], () => withAccountQuiesced(ids[1], fn));
}

/**
 * Review 9 LOW (b): { error, code } when the bundle this Mac is still settling
 * moves rows of `accountId` (removing it now would purge rows the merge or
 * move still has to carry over), else null.
 */
function _pendingReorganisationRefusal(accountId, verb) {
  try {
    const br = require('./team/bundle-run');
    if (!br.pendingAccountIds().includes(accountId)) return null;
    const st = br.bundleStatus() || {};
    const name = _accountNameOf(accountId) || 'This artist';
    const what = st.label ? `“${st.label}”` : 'a reorganisation';
    return {
      ok: false, code: 'E_BUNDLE_UNFINISHED', nothingChanged: true,
      error: `${name} can’t be ${verb} yet: ${what} still has to finish on this computer and it moves ${name}’s history. Nothing was changed — try again once it is shared.`,
    };
  } catch (_) { return null; }
}

/**
 * Review 9 F1: an owner tool (merge, move, pitch move, an Undo) runs under the
 * ONE owner-tool mutex, then every per-artist lock it needs -- its own artists
 * and the pending bundle's -- taken in one sorted, bounded acquisition. A busy
 * lock (another change, a capture still running) is an honest refusal.
 */
function _ownerToolLocked(accountIds, label, fn) {
  return require('./team/owner-tool-lock').runOwnerTool(accountIds, () => fn(), { label, deps: _bundleDeps() });
}

/**
 * fix16 w-ipc (merge-move-r1-3): run an artist-tool Undo inside the quiesce of
 * the two artists it touches. An unknown token runs unquiesced: the write model
 * refuses it ('not-found') without writing anything.
 */
async function _undoArtistToolQuiesced(undoToken, undoTargets, quiescedPair, runUndo) {
  let t = null;
  try { t = undoTargets(undoToken); } catch (_) { t = null; }
  if (!t || (!t.fromId && !t.toId)) return runUndo();
  return quiescedPair(t.fromId, t.toId, runUndo);
}

/**
 * fix16 w-ipc (critic F3): main.js tells this module when the database booted
 * read-only after a failed update (setDbBootFailure). Then every owner-data
 * write refuses with E_DB_READ_ONLY before it touches a JSON store or SQLite,
 * edition sync does not start, and status:load carries the state for a banner.
 */
let _dbBootFailureState = null;
function setDbBootFailure(failure) {
  _dbBootFailureState = failure && typeof failure === 'object'
    ? { code: typeof failure.code === 'string' ? failure.code : 'E_DB_BOOT_FAILED', kind: typeof failure.kind === 'string' ? failure.kind : null, at: typeof failure.at === 'string' ? failure.at : null }
    : null;
  if (_dbBootFailureState) {
    try { Promise.resolve(stopEditionSync()).catch(() => {}); } catch (_) { /* nothing was running */ }
  }
}
function _dbReadOnlyRefusal() {
  if (!_dbBootFailureState) return null;
  return {
    ok: false,
    code: 'E_DB_READ_ONLY',
    error: 'Your data is open read-only because Fanmetrics could not finish starting up, so nothing can be saved. Open Status to see how to fix it.',
  };
}

/**
 * fix16 w-ipc (backup-migrate): while a restore owns the database (from the
 * safety copy until the relaunch), an owner-data write that does not wait on the
 * scrape gate could commit into the file being replaced, or into the safety
 * copy's gap, and be lost. Those writes are refused until the app restarts.
 */
function _restoreRefusal(readState = () => require('./backup-service').getBackupService()._state()) {
  const readOnly = _dbReadOnlyRefusal();
  if (readOnly) return readOnly;
  let restoring = false;
  try { restoring = !!(readState() || {}).restoring; } catch (_) { restoring = false; }
  if (!restoring) return null;
  return {
    ok: false,
    code: 'E_RESTORE_IN_PROGRESS',
    error: 'A backup is being restored. Fanmetrics will restart in a moment; try again after that.',
  };
}

function _ownerToolReaderRefusal(host = _editionHost, file = _editionLastRolePath(), signals = _editionReaderSignals, markLocalEdits = _markLocalEditsOverReceived) {
  const restoring = _restoreRefusal();
  if (restoring) return restoring;
  let role = 'off';
  let answeredAtMs = null;
  try {
    const st = host ? (host.status() || {}) : {};
    role = host ? st.role : 'off';
    answeredAtMs = _serverAnsweredAtMs(st);
  } catch (_) { role = 'off'; }
  if (role === 'reader' || role === 'writer') _rememberConfirmedRole(role, file, { answeredAtMs });
  let reader = role === 'reader';
  if (!reader && role !== 'writer') {
    const remembered = _guardRememberedRole(file);
    if (remembered === 'reader') reader = true;
    else if (remembered === null) {
      let sig = null;
      try { sig = typeof signals === 'function' ? signals() : signals; } catch (_) { sig = null; }
      reader = !!(sig && sig.signedOut !== true
        && (sig.editionSync === true || (sig.received === true && sig.sharingOff !== true)));
      // The edit is allowed only once it is recorded (a failed write refuses).
      if (!reader && sig && sig.received === true) {
        let marked = false;
        try { marked = typeof markLocalEdits === 'function' && markLocalEdits() !== false; } catch (_) { marked = false; }
        if (!marked) reader = true;
      }
    }
  }
  if (!reader) return null;
  return {
    ok: false,
    code: 'E_READER_READ_ONLY',
    error: 'This Mac receives the team’s data from the writer Mac, so fixes are made there.',
  };
}

function _getEditionSyncHost() {
  if (_editionHost) return _editionHost;
  const { createEditionSyncHost } = require('./v2/sync/edition-sync-host');
  _editionHost = createEditionSyncHost({
    // fix16 w-ipc (critic F1): release / reset replace local rows, so the host
    // refuses them (E_SYNC_BUSY) while a sweep or capture writes.
    isBusy: () => _editionRecoveryBusy(),
    loadSettings: () => store.loadSettings(),
    describeRelayConfig: () => require('./team/relay-config').describeRelayConfig(),
    hasSession: () => _teamStatusSafe().authState === 'signed-in',
    buildService: _buildEditionSyncService,
    broadcast: _broadcastEditionChanged,
    broadcastDataChanged: () => _broadcastActivityFromMain('edition-applied'),
    log,
  });
  return _editionHost;
}

/** Boot / settings / sign-in entry point. Safe to call any time; a no-op when off. */
function reconcileEditionSync() {
  if (_dbBootFailureState) return Promise.resolve(false);
  try {
    const settings = store.loadSettings();
    if ((!settings || settings.editionSync !== true) && !_editionHost) return Promise.resolve(false);
  } catch (_) { if (!_editionHost) return Promise.resolve(false); }
  return _ensureDeviceRegistration('sync-start')
    .then(() => _getEditionSyncHost().reconcile())
    .catch(() => false);
}

function stopEditionSync() {
  return _editionHost ? _editionHost.stop() : undefined;
}

/** Completion hook (sweep, capture import, pitch edit). Never throws; a no-op when off. */
function _notifyEditionDataChanged() {
  try { if (_editionHost) _editionHost.notifyDataChanged(); } catch (_) { /* never poison a completion path */ }
}

/**
 * Fire-and-forget after-scrape sync trigger (U2). Call this from a
 * scrape-run COMPLETION seam only — never mid-run.
 *
 * FU-SY-6 GATE 3, AND THE ORDER OF THE TWO READS MATTERS. `syncAutoAfterScrape`
 * is a DEFAULT-ON key: absent reads as ON. On a device that has never enabled
 * in-app sync that key is, of course, absent — so reading it first would make
 * every scrape completion fire a sync cycle on a machine that never asked for
 * one. The master switch is therefore read FIRST and short-circuits, and
 * `syncAutoAfterScrape` is not read at all while sync is off.
 *
 * Once enabled, the cadence key behaves exactly as documented: an ABSENT key
 * reads as ON (default-on per the campaign brief), so only an explicit `false`
 * suppresses it within an enabled feature. Coalesced
 * via `_syncRunGate`: a completion that lands while a cycle is in flight
 * (whether that cycle was started by another completion OR by the renderer's
 * "Sync now") schedules exactly one follow-up, never a growing queue, and
 * never runs concurrently with the in-flight cycle.
 *
 * Never throws — a settings read failure is treated the same as "disabled"
 * rather than risking a scrape-completion path being poisoned by the sync
 * cadence's own bookkeeping.
 */
function _triggerSyncAfterScrapeCompletion() {
  // 1.7 edition sync: a sweep completed. No-op unless the edition service is running
  // (settings.editionSync on); never throws.
  _notifyEditionDataChanged();
  // The WHOLE gate decision — the settings read AND the property read that
  // follows it — is inside one try/catch. A settings object that throws on
  // property access (a hostile/broken store) must degrade to "disabled" the
  // same as a `loadSettings()` throw itself; splitting these into two
  // try/catches would let the second one escape uncaught.
  let enabled;
  try {
    const settings = store.loadSettings();
    // THE MASTER SWITCH FIRST, AND IT RETURNS. `syncAutoAfterScrape` is never
    // evaluated while in-app sync is off — that is the whole point of the
    // ordering, and it is what the FU-SY-6 off-state tests assert.
    //
    // ONE READER, NOT A SECOND COPY OF THE RULE. This used to inline
    // `settings[KEY] !== true`, which is the same expression the flag reader
    // had — until the 1.0.2 default flip made them disagree, at which point
    // this seam would have been the only place in the file still running the
    // old semantics. `_inappSyncEnabledFrom` is the pure half of
    // `_inappSyncEnabled`, so both callers decide identically off ONE settings
    // read, and a throwing settings object still detonates inside this try.
    if (!_inappSyncEnabledFrom(settings)) return;
    if (settings.observationDrain !== true) return; // 1.7: old observation push is opt-in
    enabled = settings.syncAutoAfterScrape !== false; // absent = ON, once enabled
  } catch (err) {
    log.warn('[sync] after-scrape cadence: settings read failed, skipping this cycle:', err && err.message);
    return;
  }
  if (!enabled) return;
  _syncRunGate.trigger();
}

// The credential NEVER leaves this function's arguments. It is validated for
// shape, handed to the sanctioned controller chain, and not stored, echoed,
// logged, or included in any error this file returns.
function _validateIdentityCredentials(raw) {
  const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const email = typeof src.email === 'string' ? src.email.trim() : '';
  const password = typeof src.password === 'string' ? src.password : '';
  if (email === '') throw new Error('An email address is required.');
  if (password === '') throw new Error('A password is required.');
  return { email, password };
}

function _validateEstablishPayload(raw) {
  if (raw === null || raw === undefined) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid identity payload.');
  const str = (v, label, max) => {
    if (v === null || v === undefined) return null;
    if (typeof v !== 'string') throw new Error(`${label} must be a string.`);
    const trimmed = v.trim();
    if (trimmed === '') return null;
    if (trimmed.length > max) throw new Error(`${label} is too long.`);
    return trimmed;
  };
  // STRICT boolean, mirroring `_validateWriterPayload`'s `on`. A truthy string
  // ('false', 'no') must not become an org-creating intent by coercion.
  if (raw.createNew !== undefined && raw.createNew !== null && typeof raw.createNew !== 'boolean') {
    throw new Error('`createNew` must be a boolean.');
  }
  return {
    orgId: str(raw.orgId, 'Organization id', 64),
    orgName: str(raw.orgName, 'Organization name', 120),
    orgSlug: str(raw.orgSlug, 'Organization slug', 120),
    deviceLabel: str(raw.deviceLabel, 'Device label', 64),
    createNew: raw.createNew === true,
  };
}

function _validateWriterPayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid writer payload.');
  const deviceRowId = typeof raw.deviceRowId === 'string' ? raw.deviceRowId.trim() : '';
  if (deviceRowId === '' || deviceRowId.length > 64) throw new Error('A device id is required.');
  if (raw.on !== undefined && typeof raw.on !== 'boolean') throw new Error('`on` must be a boolean.');
  return { deviceRowId, on: raw.on !== false };
}

// One error shape for the whole namespace, mirroring the TEAM handlers'
// `_errorResponse`: a typed code the renderer can branch on plus a message it
// can show. An untyped throw becomes a generic code rather than leaking an
// internal stack across the boundary.
function _identityErrorResponse(err) {
  const code = (err && typeof err.code === 'string' && err.code) || 'E_IDENTITY_FAILED';
  const message = (err && typeof err.message === 'string' && err.message) || 'The identity operation failed.';
  // FU-SY-6 verification round (renderer F1): `err.detail` — where
  // electron/identity/cloud-rpc.js now parks the raw PostgREST body — is
  // DELIBERATELY not on this envelope. It is logged here and goes no further,
  // so the renderer receives a typed code and canonical prose and never a
  // service error. The two returned fields are the whole contract; adding
  // `detail` to this object would silently undo the fix.
  if (err && err.detail) {
    log.warn(`[identity] ${code} detail (main-process only): ${String(err.detail)}`);
  }
  return { error: message, code };
}

function _registerIdentityHandlers(teamController) {
  const run = async (event, fn) => {
    validateSender(event);
    // FU-SY-6 GATE 4b — ALL NINE identity channels, at the one chokepoint they
    // share, BEFORE the orchestrator is asked for. `describe` is gated too: the
    // renderer's honest "not enabled" state is derived from THIS refusal (see
    // renderer/social/adapters/identity-adapter.js), which is a truer source
    // than a describe() that reported a signed-out identity the app would not
    // let anyone sign into anyway.
    if (!_inappSyncEnabled()) return _identityErrorResponse(_inappSyncDisabledError());
    try {
      return await fn(_getIdentityOrchestrator(teamController));
    } catch (err) {
      return _identityErrorResponse(err);
    }
  };

  ipcMain.handle(CHANNELS.IDENTITY.DESCRIBE, (event) =>
    run(event, (identity) => ({ ok: true, identity: identity.describe() })));

  ipcMain.handle(CHANNELS.IDENTITY.SIGN_IN, (event, payload) =>
    run(event, async (identity) => {
      const creds = _validateIdentityCredentials(payload);
      const vm = await identity.signIn(creds);
      return { ok: true, identity: vm };
    }));

  ipcMain.handle(CHANNELS.IDENTITY.SIGN_OUT, (event) =>
    run(event, async (identity) => ({ ok: true, identity: await identity.signOut() })));

  ipcMain.handle(CHANNELS.IDENTITY.MEMBERSHIPS, (event) =>
    run(event, async (identity) => {
      const memberships = await identity.listMemberships();
      // 1.8.4: who may switch this Mac to collector — the role in the active team.
      let activeOrgId = null;
      try { activeOrgId = (identity.describe() || {}).orgId || null; } catch (_) { activeOrgId = null; }
      _noteMembershipRoles(memberships, activeOrgId);
      return { ok: true, memberships };
    }));

  ipcMain.handle(CHANNELS.IDENTITY.ESTABLISH, (event, payload) =>
    run(event, async (identity) => {
      const opts = _validateEstablishPayload(payload);
      const result = await identity.establishIdentity(opts);
      return { ok: true, ...result };
    }));

  ipcMain.handle(CHANNELS.IDENTITY.DEVICES, (event) =>
    run(event, async (identity) => ({ ok: true, devices: await identity.listOrgDevices() })));

  ipcMain.handle(CHANNELS.IDENTITY.WRITER_SET, (event, payload) =>
    run(event, async (identity) => {
      const clean = _validateWriterPayload(payload);
      return { ok: true, ...(await identity.setWriterDevice(clean)) };
    }));

  ipcMain.handle(CHANNELS.IDENTITY.WRITER_REFRESH, (event) =>
    run(event, async (identity) => ({ ok: true, ...(await identity.refreshWriterDesignation()) })));

  // The evidence is the outcome THIS PROCESS recorded for the LATEST
  // `v2:sync:runOnce` attempt, never anything the renderer sends: the channel
  // takes no arguments for the same reason the sync channels take none, and the
  // record it reads is invalidated by the next attempt whatever that attempt did.
  ipcMain.handle(CHANNELS.IDENTITY.MIGRATE, (event) =>
    run(event, async (identity) => ({
      ok: true,
      ...(await identity.finalizeLegacyMigration({ syncOutcome: _lastSyncOutcome })),
    })));
}

// ---------------------------------------------------------------------------
// TEAM_CLOUD — the cloud team lifecycle namespace (FU-SY-8)
//
// The orchestration lives in `electron/v2/team/**`; this is the IPC skin over
// it, and it is deliberately the SAME skin the IDENTITY namespace wears:
// `validateSender` first, payload validation that returns `{ error, code }`
// rather than throwing across the boundary, one chokepoint that refuses while
// the master switch is off, a lazy require of the module, and a token-free
// envelope out.
//
// ── THE ONE DIFFERENCE, AND IT IS THE POINT ─────────────────────────────────
//
// `TEAM_CLOUD.INVITE_ISSUE` returns a bearer secret. It is the only channel in
// this file that ever does. That token:
//   · crosses this boundary EXACTLY ONCE (the database keeps only its SHA-256
//     hash and has no way to re-issue it),
//   · is never written to a log on this side — not at info, not at debug, and
//     not inside an error envelope,
//   · is never persisted here,
//   · and is never echoed by `INVITE_ACCEPT`, which takes one and returns
//     membership facts.
// The refusal envelope below is what makes the second bullet structural rather
// than a habit: it carries `error` and `code` and nothing else, and it is built
// from the typed refusal, never from the payload that produced it.
// ---------------------------------------------------------------------------

let _teamOrchestratorCache = null;

function _getTeamOrchestrator(teamController = null) {
  // FU-SY-8 GATE (the FU-SY-6 GATE 4a pattern, for this tree). A disabled device
  // never CONSTRUCTS a team orchestrator, so nothing under electron/v2/team/**
  // is loaded, no cloud RPC client is minted and no invitation can be issued.
  // The handler wrapper refuses first so the envelope is honest; this throw is
  // what holds for any other caller.
  if (!_inappSyncEnabled()) throw _inappSyncDisabledError();
  if (_teamOrchestratorCache) return _teamOrchestratorCache;
  const { createTeamOrchestrator } = require('./v2/team');
  const { makeAccessTokenSupplier } = require('./cloud/session-instance');
  const secretStore = _syncSecretStore();
  const cloudSession = _getSharedCloudSession();
  _teamOrchestratorCache = createTeamOrchestrator({
    secretStore,
    describeConfig: () => {
      try { return require('./team/relay-config').describeRelayConfig(); } catch (_) { return null; }
    },
    // THE SAME SUPPLIER, OVER THE SAME SESSION (R7) the sync engine and the
    // identity orchestrator use. A third answer to "which token is current" is
    // exactly the defect the shared session exists to prevent.
    getAccessToken: makeAccessTokenSupplier(cloudSession, { secretStore }),
    // The ONE identity orchestrator: enrolment delegates to its establish path
    // (see electron/v2/team/orchestrator.js's header), and the writer-cache
    // refresh after a designation change is its job, not a second copy of it.
    identityOrchestrator: _getIdentityOrchestrator(teamController),
  });
  return _teamOrchestratorCache;
}

function _resetTeamOrchestratorForTests() {
  _teamOrchestratorCache = null;
}

// The role vocabulary a payload may name. MIRRORS
// electron/v2/team/orchestrator.js's INVITABLE_ROLES, which mirrors the live
// `public.org_role` enum minus `owner` — 0008 refuses `owner` outright, so this
// is a fail-fast echo of the database's rule and never a second authority.
// Roles for individual teammates are an OPEN owner gate (SD-57): nothing here
// presumes or defaults one.
const TEAM_INVITABLE_ROLES = Object.freeze(['admin', 'manager', 'artist', 'viewer']);

function _teamObject(raw, label) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`Invalid ${label} payload.`);
  return raw;
}

function _teamId(value, label, max = 64) {
  const id = typeof value === 'string' ? value.trim() : '';
  if (id === '' || id.length > max) throw new Error(`${label} is required.`);
  return id;
}

// The invitation payload. The email is shape-checked and length-capped; whether
// it is a real account is the DATABASE's question (acceptance is bound to the
// invitee's own confirmed Auth email), not a guess made here.
function _validateInvitePayload(raw) {
  const src = _teamObject(raw, 'invitation');
  const email = typeof src.email === 'string' ? src.email.trim().toLowerCase() : '';
  if (email === '' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Enter the teammate’s email address.');
  }
  const role = typeof src.role === 'string' ? src.role.trim() : '';
  if (!TEAM_INVITABLE_ROLES.includes(role)) {
    throw new Error('Choose a role for this teammate.');
  }
  let ttlHours = 24;
  if (src.ttlHours !== undefined && src.ttlHours !== null) {
    const n = Number(src.ttlHours);
    if (!Number.isFinite(n) || n < 1 || n > 168) throw new Error('That invitation lifetime is out of range.');
    ttlHours = Math.floor(n);
  }
  return { email, role, ttlHours };
}

// THE TOKEN IS VALIDATED WITHOUT BEING QUOTED. Every failure message below
// describes the SHAPE and never contains the value — an error string is the one
// place a secret leaks without anybody meaning to write it down.
function _validateAcceptPayload(raw) {
  const src = _teamObject(raw, 'invitation');
  const token = typeof src.token === 'string' ? src.token.trim() : '';
  if (token === '') throw new Error('Paste the invitation token first.');
  if (token.length > 512) throw new Error('That invitation token is not the right shape.');
  return { token };
}

function _validateInvitationIdPayload(raw) {
  const src = _teamObject(raw, 'invitation');
  return { invitationId: _teamId(src.invitationId, 'An invitation id') };
}

function _validateEnrollPayload(raw) {
  if (raw === null || raw === undefined) return {};
  const src = _teamObject(raw, 'enrolment');
  const str = (v, label, max) => {
    if (v === null || v === undefined) return null;
    if (typeof v !== 'string') throw new Error(`${label} must be a string.`);
    const trimmed = v.trim();
    if (trimmed === '') return null;
    if (trimmed.length > max) throw new Error(`${label} is too long.`);
    return trimmed;
  };
  return {
    orgId: str(src.orgId, 'Organization id', 64),
    deviceLabel: str(src.deviceLabel, 'Device label', 64),
  };
}

function _validateDevicePayload(raw) {
  const src = _teamObject(raw, 'device');
  return { deviceRowId: _teamId(src.deviceRowId, 'A device id') };
}

function _validateMemberPayload(raw) {
  const src = _teamObject(raw, 'member');
  return { userId: _teamId(src.userId, 'A member id') };
}

// One error shape for the whole namespace, mirroring `_identityErrorResponse`.
// `err.detail` — where electron/v2/team/cloud-rpc.js parks the redacted
// PostgREST body — is DELIBERATELY not on this envelope: it is logged here and
// goes no further, so the renderer receives a typed code and canonical prose and
// never a service error. The two returned fields are the whole contract.
function _teamErrorResponse(err) {
  const code = (err && typeof err.code === 'string' && err.code) || 'E_TEAM_FAILED';
  const message = (err && typeof err.message === 'string' && err.message) || 'The team operation failed.';
  if (err && err.detail) {
    log.warn(`[team-cloud] ${code} detail (main-process only): ${String(err.detail)}`);
  }
  const envelope = { error: message, code };
  // THE ONE FIELD A REFUSAL MAY CARRY BEYOND code + message, and it is added
  // ONLY when the transport actually found one. `E_INVITE_ACTIVE_EXISTS` says
  // "revoke the live invitation first"; without naming it, that instruction is a
  // dead end the owner cannot follow. An invitation id is a row id, not a bearer
  // token — the token itself never appears in any refusal — so this discloses
  // nothing the roster would not. Conditional on purpose: every other refusal
  // keeps the two-key envelope exactly as before.
  if (err && typeof err.blockingInvitationId === 'string' && err.blockingInvitationId) {
    envelope.blockingInvitationId = err.blockingInvitationId;
  }
  return envelope;
}

function _registerTeamCloudHandlers(teamController) {
  const run = async (event, fn) => {
    validateSender(event);
    // The master switch, at the one chokepoint all seven channels share, BEFORE
    // the orchestrator is asked for — the same posture and the same envelope the
    // nine identity channels use, so a switched-off Mac answers one shape across
    // both namespaces.
    if (!_inappSyncEnabled()) return _teamErrorResponse(_inappSyncDisabledError());
    try {
      return await fn(_getTeamOrchestrator(teamController));
    } catch (err) {
      return _teamErrorResponse(err);
    }
  };

  // THE ONE-TIME TOKEN CROSSES HERE. Nothing on this path logs the result, and
  // the envelope is built field by field so a future addition to the
  // orchestrator's return cannot ride across unreviewed.
  ipcMain.handle(CHANNELS.TEAM_CLOUD.INVITE_ISSUE, (event, payload) =>
    run(event, async (team) => {
      const clean = _validateInvitePayload(payload);
      const invitation = await team.issueInvitation(clean);
      return {
        ok: true,
        invitation: {
          invitationId: invitation.invitationId,
          token: invitation.token,
          expiresAt: invitation.expiresAt,
          email: invitation.email,
          role: invitation.role,
          // D-o's evidence, crossing the boundary because the warning it powers
          // has to be shown at the one moment it can still change a decision.
          // A boolean and a role name — no token, no id beyond the invitation's
          // own, nothing the roster does not already disclose.
          reinvite: invitation.reinvite === true,
          existingRole: invitation.existingRole || null,
        },
      };
    }));

  // The token comes IN and does not go back out: the answer is the membership
  // the database granted, which is the only thing a caller needs to know.
  ipcMain.handle(CHANNELS.TEAM_CLOUD.INVITE_ACCEPT, (event, payload) =>
    run(event, async (team) => {
      const clean = _validateAcceptPayload(payload);
      const res = await team.acceptInvitation(clean);
      return {
        ok: true,
        orgId: res.orgId,
        role: res.role,
        status: res.status,
        // SYNC-21's in-transaction read-back, and the seat the admission took.
        admitVerified: res.admitVerified === true,
        seatId: res.seatId || null,
      };
    }));

  ipcMain.handle(CHANNELS.TEAM_CLOUD.INVITE_REVOKE, (event, payload) =>
    run(event, async (team) => {
      const clean = _validateInvitationIdPayload(payload);
      const res = await team.revokeInvitation(clean);
      return { ok: true, invitationId: res.invitationId, revoked: res.revoked, wasAccepted: res.wasAccepted };
    }));

  ipcMain.handle(CHANNELS.TEAM_CLOUD.DEVICE_ENROLL, (event, payload) =>
    run(event, async (team) => {
      const clean = _validateEnrollPayload(payload);
      const res = await team.enrollDevice(clean);
      return { ok: true, changed: res.changed, reason: res.reason, device: res.device, wiring: res.wiring };
    }));

  ipcMain.handle(CHANNELS.TEAM_CLOUD.DEVICE_SET_WRITER, (event, payload) =>
    run(event, async (team) => {
      const clean = _validateDevicePayload(payload);
      const { res, handoffPublish } = await _withWriterChangeHooks({ deviceRowId: clean.deviceRowId, on: true }, () => team.setWriterDevice(clean));
      return {
        ok: true,
        deviceRowId: res.deviceRowId,
        installId: res.installId,
        evidenceWriter: res.evidenceWriter,
        clearedDesignations: res.clearedDesignations,
        isWriter: res.isWriter,
        adminWriterDeviceId: res.adminWriterDeviceId,
        devices: res.devices,
        rosterError: res.rosterError,
        handoffPublish,
      };
    }));

  ipcMain.handle(CHANNELS.TEAM_CLOUD.DEVICE_REVOKE, (event, payload) =>
    run(event, async (team) => {
      const clean = _validateDevicePayload(payload);
      const res = await team.revokeDevice(clean);
      return {
        ok: true,
        deviceRowId: res.deviceRowId,
        wasEvidenceWriter: res.wasEvidenceWriter,
        replacementWriterDeviceId: res.replacementWriterDeviceId,
        // A writer-less org has to be VISIBLE, not inferred from a null
        // replacement — and the reason ('caller_not_owner' /
        // 'no_eligible_owner_device') decides which recovery the copy can
        // honestly offer, so it crosses too.
        writerElectionSkipped: res.writerElectionSkipped,
        writerElectionSkippedReason: res.writerElectionSkippedReason,
        adminWriterDeviceId: res.adminWriterDeviceId,
        devices: res.devices,
        rosterError: res.rosterError,
      };
    }));

  ipcMain.handle(CHANNELS.TEAM_CLOUD.MEMBER_REVOKE, (event, payload) =>
    run(event, async (team) => {
      const clean = _validateMemberPayload(payload);
      const res = await team.revokeMember(clean);
      return {
        ok: true,
        userId: res.userId,
        replayed: res.replayed,
        devicesRevoked: res.devicesRevoked,
        seatsReleased: res.seatsReleased,
        replacementWriterDeviceId: res.replacementWriterDeviceId,
        writerElectionSkipped: res.writerElectionSkipped,
        writerElectionSkippedReason: res.writerElectionSkippedReason,
        adminWriterDeviceId: res.adminWriterDeviceId,
        devices: res.devices,
        rosterError: res.rosterError,
      };
    }));
}

function _registerV2Handlers() {
  ipcMain.handle(CHANNELS.V2.WORKSPACE_LOAD, (event, opts) => {
    validateSender(event);
    const { loadWorkspace } = require('./v2/read-models/workspace-read-model');
    // 2026-09-27 optimize-16 W2 integration (u210): only the Roster screen's
    // read asks for — and pays for — the roster block. Nothing else from the
    // renderer is forwarded.
    return loadWorkspace({ roster: !!(opts && opts.roster === true) });
  });

  ipcMain.handle(CHANNELS.V2.DASHBOARD_LOAD, (event, accountId, opts) => {
    validateSender(event);
    validateAccountId(accountId);
    // validateDashboardOpts extracts personaId and the W4 asOfDate cap.
    // Absent/null personaId → null → artist-total (current behavior).
    // Absent/null asOfDate → null → no cap (current behavior).
    const cleanOpts = validateDashboardOpts(opts);
    const { loadDashboard } = require('./v2/read-models/dashboard-read-model');
    return loadDashboard(accountId, cleanOpts);
  });

  // V2.CALENDAR_LOAD handler removed (P6-Z) — channel retired, zero renderer
  // callers remained (Calendar screen retired at S3-T4; Timeline replaced it).
  // electron/v2/read-models/calendar-read-model.js's loadCalendar() STAYS —
  // still exercised directly by read-model unit tests.

  ipcMain.handle(CHANNELS.V2.POST_HISTORY_LOAD, (event, accountId, opts) => {
    validateSender(event);
    validateAccountId(accountId);
    // validatePostHistoryOpts already extracts/validates opts.personaId.
    const cleanOpts = validatePostHistoryOpts(opts);
    const { loadPostHistory } = require('./v2/read-models/post-history-read-model');
    return loadPostHistory(accountId, cleanOpts);
  });

  ipcMain.handle(CHANNELS.V2.POST_DETAIL_LOAD, (event, accountId, postId, opts) => {
    validateSender(event);
    validateAccountId(accountId);
    // postId is the integer posts.id (not a UUID). A malformed id returns
    // { error } rather than throwing, matching the discography-detail handler's
    // convention so a bad renderer call surfaces a friendly message.
    let id;
    try {
      id = validatePostId(postId);
    } catch (err) {
      return { error: err.message };
    }
    // CMT-02: opts.commentSort ∈ {'top','newest'} — additive, optional. Validated
    // here (not a dedicated validate.js helper) since it's the sole field; an
    // unrecognized value silently falls back to 'newest' inside the read model.
    const cleanOpts = {};
    if (opts && typeof opts === 'object' && typeof opts.commentSort === 'string') {
      cleanOpts.commentSort = opts.commentSort === 'top' ? 'top' : 'newest';
    }
    const { loadPostDetail } = require('./v2/read-models/post-detail-read-model');
    return loadPostDetail(accountId, id, cleanOpts);
  });

  // P4-3: single-post metrics-only refresh. Reuses the SAME machinery the full
  // scraper run uses — src/scrapers/post-refresh.js (already implemented +
  // tested, previously unwired) and the runner's per-base withSharedSession
  // lock, so a click here can never race a concurrent full scrape or another
  // post-refresh on the same base platform's shared browser session/cookie
  // jar. A per-(account, platform_key) debounce (mirrors scrape:refresh's
  // _refreshDebounce) stops rapid-fire clicks on different posts of the same
  // platform from queuing N concurrent browser launches — this IS the
  // rate-limit posture SUP-6..9 requires; a genuinely-new browser context per
  // refresh is exactly the cost profile a full scrape already pays per
  // platform, just for one post instead of up to maxPosts.
  const _postRefreshDebounce = new Set();
  ipcMain.handle(CHANNELS.V2.POST_DETAIL_REFRESH, async (event, accountId, postId) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.V2.POST_DETAIL_REFRESH, roRefusal);
    // 154-1 — collection hard-disable. This path calls src/scrapers/post-refresh
    // directly and never touches scraper-runner, so the runner funnel's gate
    // cannot see it. Refused BEFORE the DB read, the debounce claim, and any
    // browser session, on this handler's own { error } shape.
    if (!collectionSwitch.isCollectionEnabled()) {
      return {
        error: collectionSwitch.COLLECTION_DISABLED_MESSAGE,
        code: collectionSwitch.COLLECTION_DISABLED,
      };
    }
    // 1.8.4: the collector Mac collects only through the schedule.
    const collectorRefusal = _collectorManualRefusal();
    if (collectorRefusal) return { error: collectorRefusal.error, code: collectorRefusal.code };
    validateAccountId(accountId);
    let id;
    try {
      id = validatePostId(postId);
    } catch (err) {
      return { error: err.message };
    }
    const db = require('./v2/db/helpers/db-safe').getDbSafe();
    if (!db) return { error: 'Database unavailable' };
    const row = db.prepare(
      'SELECT id, platform_key, base_platform, external_post_id, url, published_at, indexed_at, payload_json FROM posts WHERE id = ? AND account_id = ? AND deleted_at IS NULL'
    ).get(id, accountId);
    if (!row) return { error: 'Post not found' };

    const { accounts } = store.loadAccounts();
    const account = accounts.find((a) => a.id === accountId);
    const platformConfig = account && account.platforms && account.platforms[row.platform_key];
    if (!platformConfig || !platformConfig.enabled) {
      return { error: 'This platform is no longer connected for this artist.' };
    }

    const key = `${accountId}:${row.platform_key}`;
    if (_postRefreshDebounce.has(key)) {
      return { error: 'A refresh is already in progress for this platform. Try again in a moment.' };
    }
    _postRefreshDebounce.add(key);
    try {
      const settings = store.loadSettings();
      const refreshConfig = {
        apifyToken: settings.apifyToken,
        youtubeApiKey: settings.youtubeApiKey,
        platformUsername: platformConfig.username || null,
        userDataPath: app.getPath('userData'),
      };
      const { refreshPost } = require('../src/scrapers/post-refresh');
      const post = { id: row.external_post_id, url: row.url };

      const runOne = () => refreshPost(row.platform_key, post, refreshConfig);
      const { BROWSER_SESSION_BASES } = require('./shared/platform-constants');
      const { withSharedSession } = require('./scraper-runner'); // PERF-152: lazy
      const result = BROWSER_SESSION_BASES.has(row.base_platform)
        ? await withSharedSession(row.base_platform, runOne)
        : await runOne();

      // Facebook (and any future soft-skip) — honest, not a failure.
      if (result && result.skipped) {
        return { ok: true, skipped: true, reason: result.reason || null, hint: result.hint || null };
      }

      const capturedAt = new Date().toISOString();
      // upsertPost (called inside mirrorPostUpdate) unconditionally rewrites
      // EVERY post column (caption/title/description/url/post_type/
      // published_at/payload_json) from whatever object we pass it — it has
      // no partial-update mode. Passing a minimal {id, metrics} object here
      // would silently NULL OUT the post's caption/title/url/date on every
      // single-post refresh. Start from the EXISTING payload_json (the full
      // original scraped post, including its raw `date` string) and only
      // overlay the freshly-refreshed metric fields, so everything else
      // round-trips unchanged.
      let existingPayload = {};
      try { existingPayload = JSON.parse(row.payload_json || '{}'); } catch (_) { /* malformed — fall back to {} */ }
      // P4-FIX-2: route through store.updatePostInIndex (post-index-store.js),
      // the DESIGNED single entry point for a single-post update, instead of
      // calling posts-mirror's mirrorPostUpdate directly. JSON post-index.json
      // is the source of truth (mirror.js's own doc-comment: "The JSON write
      // has already succeeded before this is called") — calling
      // mirrorPostUpdate directly, as this handler previously did, wrote
      // SQLite only and left post-index.json (and therefore the calendar/
      // archive surfaces that read it) permanently stale. updatePostInIndex
      // writes JSON first, then calls mirrorPostUpdate itself, so both stores
      // now update together, in the correct order, exactly like every other
      // single-post write path in this codebase.
      const { buildCanonicalKey } = require('./v2/db/helpers/canonical-key');
      const postKey = buildCanonicalKey(row.platform_key, row.external_post_id);
      await store.updatePostInIndex(accountId, postKey, {
        ...existingPayload,
        id: row.external_post_id,
        platform: row.platform_key,
        url: row.url || existingPayload.url || null,
        likes: result.likes ?? null,
        comments: result.comments ?? null,
        views: result.views ?? null,
        shares: result.shares ?? null,
        saves: result.saves ?? null,
      });

      return {
        ok: true,
        metrics: {
          likes: result.likes ?? null,
          comments: result.comments ?? null,
          views: result.views ?? null,
          shares: result.shares ?? null,
          saves: result.saves ?? null,
          capturedAt,
        },
      };
    } catch (err) {
      log.warn(`[post:refresh] failed for post ${id} (${row.platform_key}):`, err && err.message);
      return { error: err && err.message ? err.message : 'Refresh failed' };
    } finally {
      _postRefreshDebounce.delete(key);
    }
  });

  // S6-C1: Library "cohorts" view mode — per-post engagement-over-post-age
  // trajectories grouped into publish-window cohorts (S6-CONTENT-DECISIONS D2,
  // INTERACTION-SPEC G4). Read-only, no mutation. validateCohortTrajectoriesOpts
  // extracts/validates range, groupBy, and personaId; null personaId = artist
  // total (today's behavior for the shared posts universe).
  ipcMain.handle(CHANNELS.V2.COHORT_TRAJECTORIES_LOAD, (event, accountId, opts) => {
    validateSender(event);
    validateAccountId(accountId);
    const cleanOpts = validateCohortTrajectoriesOpts(opts);
    const { loadCohortTrajectories } = require('./v2/read-models/cohort-trajectories-read-model');
    return loadCohortTrajectories(accountId, cleanOpts);
  });

  // Owner ruling 2026-07-13: post-detail "this post across platforms" lens —
  // the SAME post reposted on other platforms (Compare's caption-core match),
  // each instance carrying its own trajectory series. Read-only, no mutation.
  // postId is the integer posts.id; a malformed id returns { error } rather
  // than throwing (same convention as POST_DETAIL_LOAD).
  ipcMain.handle(CHANNELS.V2.SAME_POST_TRAJECTORIES_LOAD, (event, accountId, postId) => {
    validateSender(event);
    validateAccountId(accountId);
    let id;
    try {
      id = validatePostId(postId);
    } catch (err) {
      return { error: err.message };
    }
    const { loadSamePostTrajectories } = require('./v2/read-models/cohort-trajectories-read-model');
    return loadSamePostTrajectories(accountId, id);
  });

  ipcMain.handle(CHANNELS.V2.ACTIVITY_LOAD, (event, opts) => {
    validateSender(event);
    const limit = opts && typeof opts.limit === 'number' ? opts.limit : undefined;
    // Optional artist scope for the recent-activity feed (3.5 rewrite). Absent =
    // unscoped (today's behavior). A present value must be a valid account id;
    // the read model only scopes the `runs` feed (in-flight + 24h rollup stay
    // global by design).
    let accountId;
    if (opts && opts.accountId != null) {
      validateAccountId(opts.accountId);
      accountId = opts.accountId;
    }
    const { loadActivity } = require('./v2/read-models/activity-read-model');
    // includeAcknowledged (migration 012): default true — dismissed failed runs
    // stay in the feed (rendered muted); pass false to drop them entirely.
    const includeAcknowledged = opts && opts.includeAcknowledged === false ? false : undefined;
    return loadActivity({ limit, accountId, includeAcknowledged });
  });

  // ONB-12 — synchronous read of the Stage 2A JSON→SQLite backfill's
  // in-memory status (electron/v2/import/bootstrap-import.js). No accountId:
  // the backfill is workspace-wide, not scoped to one account. Never throws —
  // bootstrap-import.js's getBootstrapStatus() is a plain in-memory object
  // read, same posture as every other honest-empty V2 read model here.
  ipcMain.handle(CHANNELS.V2.IMPORT_BOOTSTRAP_STATUS, (event) => {
    validateSender(event);
    const bootstrapImport = require('./v2/import/bootstrap-import');
    return bootstrapImport.getBootstrapStatus();
  });

  // ACTIVITY ACK (migration 012) — dismiss specific failed runs from the
  // activity surface. Idempotent (first acknowledgement timestamp wins).
  // Broadcasts activity:update so every open window re-pulls the calmed
  // failedLast24h count immediately.
  ipcMain.handle(CHANNELS.V2.ACTIVITY_ACK, (event, payload) => {
    validateSender(event);
    const rsRefusal = _restoreRefusal();
    if (rsRefusal) return rsRefusal;
    let clean;
    try {
      clean = validateActivityAckPayload(payload);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { acknowledgeRuns } = require('./v2/write-models/scrape-runs');
      const result = acknowledgeRuns(clean);
      if (result === null) return { error: 'Database unavailable' };
      _broadcastActivityFromMain('ack');
      return result;
    } catch (err) {
      log.error('[activity] ack failed:', err.message);
      return { error: err.message };
    }
  });

  // ACTIVITY ACK ALL FAILED (migration 012) — dismiss every unacknowledged
  // failed run, optionally scoped to one artist and/or capped to runs started
  // before an ISO timestamp (the snapshot the renderer showed the user).
  ipcMain.handle(CHANNELS.V2.ACTIVITY_ACK_ALL_FAILED, (event, opts) => {
    validateSender(event);
    const rsRefusal = _restoreRefusal();
    if (rsRefusal) return rsRefusal;
    let clean;
    try {
      clean = validateActivityAckAllOpts(opts);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { acknowledgeAllFailed } = require('./v2/write-models/scrape-runs');
      const result = acknowledgeAllFailed(clean);
      if (result === null) return { error: 'Database unavailable' };
      _broadcastActivityFromMain('ack');
      return result;
    } catch (err) {
      log.error('[activity] ack-all-failed failed:', err.message);
      return { error: err.message };
    }
  });

  // PLAYLISTING — pitch_submissions read (S6). Artist-level, read-only. opts is
  // accepted for signature parity but currently carries no scope.
  ipcMain.handle(CHANNELS.V2.PLAYLISTING_LOAD, (event, accountId, opts) => {
    validateSender(event);
    validateAccountId(accountId);
    const { loadPlaylisting } = require('./v2/read-models/playlisting-read-model');
    return loadPlaylisting(accountId, opts || null);
  });

  // PLAYLISTING — update pitch status (manual status editing from the UI).
  ipcMain.handle(CHANNELS.V2.PLAYLISTING_UPDATE_STATUS, async (event, payload) => {
    validateSender(event);
    const leased = _pitchWriteLeased();
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal && !(leased && roRefusal.code === 'E_READER_READ_ONLY')) return _readerRefusalFor(CHANNELS.V2.PLAYLISTING_UPDATE_STATUS, roRefusal);
    const p = payload || {};
    validateAccountId(p.accountId);
    if (!p.pitchId) throw new Error('pitchId required');
    const VALID = new Set(['pending', 'accepted', 'rejected']);
    if (!p.status || !VALID.has(String(p.status).toLowerCase())) throw new Error('Invalid status');
    const { updatePitchStatus } = require('./v2/write-models/pitches');
    const write = () => updatePitchStatus({
      accountId: p.accountId,
      pitchId: p.pitchId,
      status: String(p.status).toLowerCase(),
      dateResolved: 'dateResolved' in p ? p.dateResolved : undefined,
      feedback: p.feedback,
    });
    const res = leased ? await _pitchTeamWrite(p.accountId, 'status change', write) : await _unleasedWrite('pitches', write);
    _notifyEditionDataChanged();
    return res;
  });

  // PLAYLISTING — add a manually-logged pitch submission.
  ipcMain.handle(CHANNELS.V2.PLAYLISTING_ADD_PITCH, async (event, payload) => {
    validateSender(event);
    const leased = _pitchWriteLeased();
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal && !(leased && roRefusal.code === 'E_READER_READ_ONLY')) return _readerRefusalFor(CHANNELS.V2.PLAYLISTING_ADD_PITCH, roRefusal);
    const p = payload || {};
    validateAccountId(p.accountId);
    if (!p.platformKey || typeof p.platformKey !== 'string') throw new Error('platformKey required');
    const VALID = new Set(['pending', 'accepted', 'rejected']);
    const status = p.status ? String(p.status).toLowerCase() : 'pending';
    if (!VALID.has(status)) throw new Error('Invalid status');
    const { addPitchSubmission } = require('./v2/write-models/pitches');
    const write = () => addPitchSubmission({
      accountId: p.accountId,
      platformKey: String(p.platformKey).toLowerCase(),
      trackTitle:  p.trackTitle  ? String(p.trackTitle).slice(0, 500)  : null,
      playlistName: p.playlistName ? String(p.playlistName).slice(0, 500) : null,
      curatorName:  p.curatorName  ? String(p.curatorName).slice(0, 500)  : null,
      datePitched:  p.datePitched  ? String(p.datePitched).slice(0, 20)   : null,
      status,
      credits: p.credits != null ? Number(p.credits) : null,
      notes:   p.notes   ? String(p.notes).slice(0, 2000) : null,
    });
    const res = leased ? await _pitchTeamWrite(p.accountId, 'pitch', write) : await _unleasedWrite('pitches', write);
    _notifyEditionDataChanged();
    return res;
  });

  // PLAYLIST FOLLOWERS — refresh follower counts for the accepted-pitch Spotify
  // playlists of an account (migration 041). Fetches followers.total via the
  // Spotify Web API and upserts a dated snapshot per playlist. Honest early-out
  // ({ ok:false, error:'spotify_not_configured' }) when creds are absent;
  // per-playlist failures are tolerated (never aborts the batch). Artist-level.
  ipcMain.handle(CHANNELS.V2.PLAYLIST_FOLLOWERS_REFRESH, async (event, accountId) => {
    validateSender(event);
    const leased = _pitchWriteLeased();
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal && !(leased && roRefusal.code === 'E_READER_READ_ONLY')) return _readerRefusalFor(CHANNELS.V2.PLAYLIST_FOLLOWERS_REFRESH, roRefusal);
    validateAccountId(accountId);
    const { refreshPlaylistFollowers } = require('./v2/write-models/playlist-followers');
    // playlist_follower_snapshots travels in the 'pitches' partition.
    if (leased) return _pitchTeamWrite(accountId, 'playlist size refresh', () => refreshPlaylistFollowers({ accountId }));
    return _unleasedWrite('pitches', () => refreshPlaylistFollowers({ accountId }));
  });

  // PLAYLIST FOLLOWERS — per-playlist follower snapshot series (migration 041).
  // Read-only, artist-level. Returns latest/delta/singlePoint + date-ascending
  // series per playlist; honest empty ({ playlists: [] }) on no snapshots.
  ipcMain.handle(CHANNELS.V2.PLAYLIST_FOLLOWERS_LIST, (event, accountId) => {
    validateSender(event);
    validateAccountId(accountId);
    const { loadPlaylistFollowerTrends } = require('./v2/read-models/playlist-followers-read-model');
    return loadPlaylistFollowerTrends(accountId);
  });

  // TRENDS HUB — cross-domain bucketed series for the Trends comparison hub
  // (3.6). Read-only. opts = { personaId?, rangeDays?, group? }; personaId
  // scopes SOCIAL metrics only (the read model keeps streaming/playlisting
  // artist-level per CLAUDE.md).
  ipcMain.handle(CHANNELS.V2.TRENDS_HUB_LOAD, (event, accountId, opts) => {
    validateSender(event);
    validateAccountId(accountId);
    const cleanOpts = validateTrendsHubOpts(opts);
    const { loadTrendsHub } = require('./v2/read-models/trends-hub-read-model');
    return loadTrendsHub(accountId, cleanOpts);
  });

  // CORRELATION — the flagship cross-platform correlation math (Phase 2.5,
  // DESIGN-SPEC §5 row 1) for Timeline/Today/Explore. Composition only — see
  // electron/v2/read-models/correlation-read-model.js. Malformed opts (bad
  // metric key, bad event shape) are caught and returned as { error } rather
  // than thrown, matching the COVERAGE_LOAD handler's envelope above.
  ipcMain.handle(CHANNELS.V2.IMPACT_COMPUTE, (event, accountId, opts) => {
    validateSender(event);
    let cleanOpts;
    try {
      validateAccountId(accountId);
      cleanOpts = validateImpactOpts(opts);
    } catch (err) {
      return { error: err.message };
    }
    const { computeImpactWindow } = require('./v2/read-models/correlation-read-model');
    // 1.6 B6: the BATCH form answers every { event, windowDays } in ONE call
    // (Ask's release-lift family used to make one call per release × window).
    if (cleanOpts.batch) {
      const { batch, ...shared } = cleanOpts;
      return { results: batch.map((it) => computeImpactWindow(accountId, { ...shared, ...it })) };
    }
    return computeImpactWindow(accountId, cleanOpts);
  });

  // LEADLAG_COMPUTE handler removed 2026-08-31 (IPC reaping) — channel had zero renderer callers.

  // POTENTIAL DRIVERS — the inverted timing question (owner directive §10.6h).
  // Starts from detected rises and ranks every candidate event that PRECEDED or
  // CO-OCCURRED with each one. Same { error } envelope as the two handlers above.
  ipcMain.handle(CHANNELS.V2.DRIVERS_COMPUTE, (event, accountId, opts) => {
    validateSender(event);
    let cleanOpts;
    try {
      validateAccountId(accountId);
      cleanOpts = validateDriversOpts(opts);
    } catch (err) {
      return { error: err.message };
    }
    const { loadDrivers } = require('./v2/read-models/drivers-read-model');
    return loadDrivers(accountId, cleanOpts);
  });

  // BRIEFING_LOAD handler removed (2026-09-24 optimize-16 C2) — zero renderer callers.

  // TIMELINE — windowed six-lane composition + eventsByDay heat feed (S3-T0,
  // DESIGN-SPEC §4.2 / §5 "timeline composition — thin"). PURE COMPOSITION of
  // posts/releases/pitching/milestones/imports/goals — see
  // electron/v2/read-models/timeline-read-model.js. startIso/endIso are
  // REQUIRED (D1: pans/zooms are caller state); malformed opts are caught and
  // returned as { error }, matching the briefing/correlation handlers' envelope.
  ipcMain.handle(CHANNELS.V2.TIMELINE_LOAD, (event, accountId, opts) => {
    validateSender(event);
    let cleanOpts;
    try {
      validateAccountId(accountId);
      cleanOpts = validateTimelineOpts(opts);
    } catch (err) {
      return { error: err.message };
    }
    const { loadTimeline } = require('./v2/read-models/timeline-read-model');
    return loadTimeline(accountId, cleanOpts);
  });

  // SYNC — per-platform last-sync status from the stream_imports ledger (S6).
  ipcMain.handle(CHANNELS.V2.SYNC_STATUS_LOAD, (event, accountId) => {
    validateSender(event);
    validateAccountId(accountId);
    const { loadSyncStatus } = require('./v2/read-models/sync-read-model');
    return loadSyncStatus(accountId);
  });

  // COVERAGE — per-platform trailing-window gap stats + History Vault
  // (Phase 2.5, DESIGN-SPEC §5 row 3). accountId is OPTIONAL — omitted scopes
  // across every enabled connection workspace-wide (same posture as HEALTH_LOAD).
  ipcMain.handle(CHANNELS.V2.COVERAGE_LOAD, (event, accountId, opts) => {
    validateSender(event);
    let cleanAccountId;
    let cleanOpts;
    try {
      cleanAccountId = validateAccountIdOpt(accountId);
      cleanOpts = validateCoverageOpts(opts);
    } catch (err) {
      return { error: err.message };
    }
    const { loadCoverage } = require('./v2/read-models/coverage-read-model');
    return loadCoverage(cleanAccountId, cleanOpts);
  });

  // COMMENTS INTEL — cross-post comment analytics (DESIGN-SPEC §4.5, §5 row 4).
  // accountId is REQUIRED (unlike coverage/health — comment intelligence is
  // always scoped to one artist). opts.postId additionally scopes a `perPost`
  // block to one specific post.
  ipcMain.handle(CHANNELS.V2.COMMENTS_INTEL, (event, accountId, opts) => {
    validateSender(event);
    let cleanOpts;
    try {
      validateAccountId(accountId);
      cleanOpts = validateCommentsIntelOpts(opts);
    } catch (err) {
      return { error: err.message };
    }
    const { loadCommentIntel } = require('./v2/read-models/comment-intel-read-model');
    return loadCommentIntel(accountId, cleanOpts);
  });

  // PITCH ROI — pitching funnel/cost/curator/aging ledger (DESIGN-SPEC §4.4
  // Pitching tab, §5 row 5; ledger A2 + Curator CRM board A6). accountId is
  // REQUIRED (pitches are always artist-scoped, same posture as playlisting).
  ipcMain.handle(CHANNELS.V2.PITCH_ROI, (event, accountId, opts) => {
    validateSender(event);
    let cleanOpts;
    try {
      validateAccountId(accountId);
      cleanOpts = validatePitchRoiOpts(opts);
    } catch (err) {
      return { error: err.message };
    }
    const { loadPitchRoi } = require('./v2/read-models/pitch-roi-read-model');
    return loadPitchRoi(accountId, cleanOpts);
  });

  // SOURCES — stream-source mix from audience_sources (Phase D).
  ipcMain.handle(CHANNELS.V2.SOURCES_LOAD, (event, accountId, opts) => {
    validateSender(event);
    validateAccountId(accountId);
    const { loadSources } = require('./v2/read-models/sources-read-model');
    return loadSources(accountId, opts || null);
  });

  // AUDIENCE — demographics + geo read model (migration 007).
  // Returns { demographics: DemographicsVM, geo: GeoVM } combined in one IPC round-trip.
  // S7 D1: opts.pooled === true additionally attaches `pooled: PooledAudienceVM`
  // (loadPooled) — the cross-platform pooling math sunk server-side out of the
  // discography-adapter/trends-audience-trends renderer twins. Existing channel,
  // richer VM (spec §5 "existing channel, richer VM" — no new channel needed);
  // omitting opts.pooled keeps the response byte-identical to before S7, so
  // every other caller of AUDIENCE_LOAD pays nothing.
  ipcMain.handle(CHANNELS.V2.AUDIENCE_LOAD, (event, accountId, opts) => {
    validateSender(event);
    validateAccountId(accountId);
    const { loadAudienceDemographics, loadAudienceGeo, loadPooled } = require('./v2/read-models/audience-read-model');
    const result = {
      demographics: loadAudienceDemographics(accountId, opts || null),
      geo:          loadAudienceGeo(accountId, opts || null),
    };
    if (opts && opts.pooled === true) {
      result.pooled = loadPooled(accountId, opts);
    }
    return result;
  });

  // S9 B4 — SPOTIFY SUPER LISTENERS. Single-platform dated series typed out of
  // daily_snapshots.payload_json.super_listeners (collected since Nov 2023,
  // never read until now). Read-only, no lock, no migration. Malformed opts
  // return { error } rather than throwing — the read itself never throws.
  ipcMain.handle(CHANNELS.V2.SPOTIFY_SUPER_LISTENERS_LOAD, (event, accountId, opts) => {
    validateSender(event);
    validateAccountId(accountId);
    let cleanOpts;
    try {
      cleanOpts = validateSuperListenersOpts(opts);
    } catch (err) {
      return { error: err.message };
    }
    const { loadSpotifySuperListeners } = require('./v2/read-models/spotify-super-listeners-read-model');
    return loadSpotifySuperListeners(accountId, cleanOpts);
  });

  // S9 B2 — TWITCH PRESENCE. Promotes the collected-but-unreadable Twitch
  // viewer captures + daily is_live flags to a typed read. Current state and
  // raw dated points only: per S9 §8 a 55-capture single-service set cannot
  // carry a benchmark, so nothing here is averaged or trended.
  ipcMain.handle(CHANNELS.V2.TWITCH_PRESENCE_LOAD, (event, accountId, opts) => {
    validateSender(event);
    validateAccountId(accountId);
    let cleanOpts;
    try {
      cleanOpts = validateTwitchPresenceOpts(opts);
    } catch (err) {
      return { error: err.message };
    }
    const { loadTwitchPresence } = require('./v2/read-models/twitch-presence-read-model');
    return loadTwitchPresence(accountId, cleanOpts);
  });

  // SURGE — "Surging Now" deterministic anomaly engine (problem sheet §5.1).
  // Read-only, SQL-first, no LLM. opts.personaId scopes the POSTS half only;
  // release surge is always artist-level (matches the discography posture).
  ipcMain.handle(CHANNELS.V2.SURGE_LOAD, (event, accountId, opts) => {
    validateSender(event);
    validateAccountId(accountId);
    const { loadSurge } = require('./v2/read-models/surge-read-model');
    return loadSurge(accountId, opts || null);
  });

  // FINDINGS (U7, 2026-08-27) — the explore-engine roster reaches the renderer.
  // Read-only, one account, current generation only. The read model never
  // throws: a failure is `{ read:false, reason }` on the VM, which the Today
  // widgets render as a typed absence rather than as an empty roster. It takes
  // NO opts: there is nothing here to scope by persona (a finding addresses an
  // engine entity, not a persona) and no window to pick.
  ipcMain.handle(CHANNELS.V2.FINDINGS_LOAD, (event, accountId) => {
    validateSender(event);
    validateAccountId(accountId);
    const { loadFindings } = require('./v2/read-models/findings-read-model');
    return loadFindings(accountId);
  });

  // OBSERVATIONS (OBS-RM, 2026-08-27) — the FIRST consumer of migration 042's
  // `observations` table. Read-only. Until this landed, `PUBLISHABLE_TABLES`
  // was exactly ['observations'] and the pull transport applied crossed rows
  // into it while NO read model read it: a pull-only device was a write-only
  // sink. This is the channel that makes received evidence visible.
  //
  // accountId is OPTIONAL (same posture as COVERAGE_LOAD / HEALTH_LOAD) —
  // omitted reads the whole device, which is what the Settings › Sync surface
  // wants. The read model never throws: a failure is `{ read:false, reason }`.
  ipcMain.handle(CHANNELS.V2.OBSERVATIONS_LOAD, (event, accountId, opts) => {
    validateSender(event);
    let cleanAccountId;
    let cleanOpts;
    try {
      cleanAccountId = validateAccountIdOpt(accountId);
      cleanOpts = validateObservationsOpts(opts);
    } catch (err) {
      return { error: err.message };
    }
    const { loadObservationsEvidence } = require('./v2/read-models/observations-read-model');
    return loadObservationsEvidence(cleanAccountId, cleanOpts);
  });

  // AUDIENCE_RELEASE_GEO — per-song (release-scoped) geo (migration 024). SEPARATE
  // channel from AUDIENCE_LOAD so empty / non-Apple sessions pay nothing. With a
  // releaseId → one release's ReleaseGeoVM; without → all per-song geo for the
  // account ({ songs:[{releaseId,title,plays,geo}] }) to drive the song selector.
  ipcMain.handle(CHANNELS.V2.AUDIENCE_RELEASE_GEO_LOAD, (event, accountId, releaseId, opts) => {
    validateSender(event);
    validateAccountId(accountId);
    const { loadReleaseGeo, loadReleaseGeoAll } = require('./v2/read-models/audience-read-model');
    if (releaseId == null || releaseId === '') {
      return loadReleaseGeoAll(accountId, opts || null);
    }
    let id;
    try {
      id = validateReleaseId(releaseId);
    } catch (err) {
      return { error: err.message };
    }
    return loadReleaseGeo(accountId, id, opts || null);
  });

  // NOTIFICATIONS — pitch status events (migration 015). Read-only list + markSeen.
  ipcMain.handle(CHANNELS.V2.NOTIFICATIONS_LIST, (event, accountId, opts) => {
    validateSender(event);
    validateAccountId(accountId);
    const { loadNotifications } = require('./v2/read-models/notifications-read-model');
    return loadNotifications(accountId, opts || null);
  });

  // NOTIFICATIONS_MARK_SEEN handler removed 2026-08-31 (IPC reaping) — channel had zero renderer callers.

  // NOTIFICATIONS — callout acknowledgement (migration 017).
  // loadCallouts — unacknowledged events driving the Playlisting callout strip.
  ipcMain.handle(CHANNELS.V2.NOTIFICATIONS_LOAD_CALLOUTS, (event, accountId) => {
    validateSender(event);
    validateAccountId(accountId);
    const { loadUnacknowledgedEvents } = require('./v2/read-models/notifications-read-model');
    return loadUnacknowledgedEvents(accountId);
  });

  // ack — acknowledge specific events by id; idempotent.
  ipcMain.handle(CHANNELS.V2.NOTIFICATIONS_ACK, (event, payload) => {
    validateSender(event);
    const rsRefusal = _restoreRefusal();
    if (rsRefusal) return rsRefusal;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return { error: 'Invalid payload: expected { ids: string[] }' };
    }
    const ids = payload.ids;
    if (!Array.isArray(ids) || ids.length === 0) {
      return { error: 'ids must be a non-empty array' };
    }
    if (ids.length > 200) {
      return { error: 'ids may contain at most 200 entries' };
    }
    const cleanIds = ids.filter((id) => typeof id === 'string' && id);
    try {
      const { acknowledgePitchEvents } = require('./v2/write-models/pitches');
      const result = acknowledgePitchEvents({ ids: cleanIds });
      if (result === null) return { error: 'Database unavailable' };
      return result;
    } catch (err) {
      log.error('[notifications] ack failed:', err.message);
      return { error: err.message };
    }
  });

  // ackAll — acknowledge all unacknowledged events for an account ("Dismiss all").
  ipcMain.handle(CHANNELS.V2.NOTIFICATIONS_ACK_ALL, (event, payload) => {
    validateSender(event);
    const rsRefusal = _restoreRefusal();
    if (rsRefusal) return rsRefusal;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return { error: 'Invalid payload: expected { accountId: string }' };
    }
    const accountId = payload.accountId;
    try {
      validateAccountId(accountId);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { acknowledgeAllPitchEvents } = require('./v2/write-models/pitches');
      const result = acknowledgeAllPitchEvents({ accountId });
      if (result === null) return { error: 'Database unavailable' };
      return result;
    } catch (err) {
      log.error('[notifications] ackAll failed:', err.message);
      return { error: err.message };
    }
  });

  // ─── PERSONAS — social-only subdivision of an artist (3.5 rewrite) ─────────
  // SQLite-native. Reads via personas-read-model; writes via the v2 write-model.
  // Per-account lock serializes writes (create/update/delete/assign).

  ipcMain.handle(CHANNELS.PERSONAS.LIST, (event, accountId) => {
    validateSender(event);
    validateAccountId(accountId);
    const { loadPersonas } = require('./v2/read-models/personas-read-model');
    return loadPersonas(accountId);
  });

  ipcMain.handle(CHANNELS.PERSONAS.CREATE, async (event, accountId, payload) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.PERSONAS.CREATE, roRefusal);
    validateAccountId(accountId);
    let data;
    try {
      data = validatePersonaPayload(payload);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { upsertPersona } = require('./v2/write-models/personas');
      const id = uuidv4();
      const result = await withLock(LOCK_PERSONAS(accountId), () =>
        upsertPersona({ id, accountId, name: data.name, isPrimary: data.isPrimary === true, payload: data.payload || {} }),
      );
      if (!result) return { error: 'Database unavailable' };
      return { ok: true, persona: { id: result.id, accountId, name: data.name, isPrimary: data.isPrimary === true } };
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.PERSONAS.UPDATE, async (event, accountId, personaId, patch) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.PERSONAS.UPDATE, roRefusal);
    validateAccountId(accountId);
    let id;
    let data;
    try {
      id = validateReleaseId(personaId); // shared opaque-id rules
      data = validatePersonaPayload(patch);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { upsertPersona } = require('./v2/write-models/personas');
      // SETT-01: pass isPrimary through as-is (tri-state). data.isPrimary is
      // `undefined` when the field was omitted from the patch (e.g. a plain
      // rename { name }) — upsertPersona treats undefined as "preserve the
      // row's current is_primary" rather than coercing it to false, which
      // previously demoted the PRIMARY persona on every name-only rename.
      const result = await withLock(LOCK_PERSONAS(accountId), () =>
        upsertPersona({ id, accountId, name: data.name, isPrimary: data.isPrimary, payload: data.payload || {} }),
      );
      if (!result) return { error: 'Database unavailable' };
      return { ok: true, persona: { id: result.id, accountId, name: data.name, isPrimary: result.isPrimary } };
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.PERSONAS.DELETE, async (event, accountId, personaId) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.PERSONAS.DELETE, roRefusal);
    validateAccountId(accountId);
    let id;
    try {
      id = validateReleaseId(personaId);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { deletePersona } = require('./v2/write-models/personas');
      // NAV-3: thread accountId so the delete is tenant-scoped + primary-guarded.
      const result = await withLock(LOCK_PERSONAS(accountId), () => deletePersona({ id, accountId }));
      if (!result) return { error: 'Database unavailable' };
      if (result.ok === false) return { error: result.error || 'Could not delete persona' };
      return { ok: true, removed: result.removed };
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.PERSONAS.ASSIGN_PLATFORM, async (event, accountId, payload) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.PERSONAS.ASSIGN_PLATFORM, roRefusal);
    validateAccountId(accountId);
    let data;
    try {
      data = validateAssignPlatformPayload(payload);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { assignPlatformToPersona } = require('./v2/write-models/personas');
      const result = await withLock(LOCK_PERSONAS(accountId), () =>
        assignPlatformToPersona({ accountId, platformKey: data.platformKey, personaId: data.personaId }),
      );
      if (!result) return { error: 'Database unavailable' };
      if (!result.ok) return { error: result.error || 'Platform account not found' };
      return { ok: true, changed: result.changed };
    } catch (err) {
      return { error: err.message };
    }
  });

  // ─── DISCOGRAPHY / RELEASES — artist-level catalog reads (3.5 rewrite) ─────
  // Stage 2 wires the channel against a Stage-3 stub read model. Same export
  // names; Stage 3 fills the bodies.

  ipcMain.handle(CHANNELS.DISCOGRAPHY.LOAD, (event, accountId, opts) => {
    validateSender(event);
    validateAccountId(accountId);
    // validateDiscographyOpts extracts the W4 asOfDate cap. personaId is not
    // accepted (streaming is artist-level, never persona-scoped).
    const cleanOpts = validateDiscographyOpts(opts);
    const { loadDiscography } = require('./v2/read-models/discography-read-model');
    return loadDiscography(accountId, cleanOpts);
  });

  ipcMain.handle(CHANNELS.DISCOGRAPHY.STREAMS, (event, accountId, opts) => {
    validateSender(event);
    validateAccountId(accountId);
    // Streaming is ARTIST-LEVEL: the read model ignores any personaId in opts.
    const { loadStreamsByService } = require('./v2/read-models/discography-read-model');
    return loadStreamsByService(accountId, opts || null);
  });

  // w2a1i (2026-09-25): per-song Spotify readings for the Catalog report and
  // the rail (DESIGN-1.6 §5.4). READ-ONLY SELECT over release_metric_points;
  // adds no request, poll or collection step.
  ipcMain.handle(CHANNELS.DISCOGRAPHY.SPOTIFY_READINGS, (event, accountId) => {
    validateSender(event);
    validateAccountId(accountId);
    const { loadSpotifyReadings } = require('./v2/read-models/spotify-readings-read-model');
    return loadSpotifyReadings(accountId);
  });

  ipcMain.handle(CHANNELS.DISCOGRAPHY.RELEASE_DETAIL, (event, accountId, releaseId) => {
    validateSender(event);
    validateAccountId(accountId);
    let id;
    try {
      id = validateReleaseId(releaseId);
    } catch (err) {
      return { error: err.message };
    }
    const { loadReleaseDetail } = require('./v2/read-models/discography-read-model');
    return loadReleaseDetail(accountId, id);
  });

  // Manual cover upload: open an image picker, inline the chosen file as a data:
  // URL, and store it on the release's payload_json (artist-scoped, under
  // LOCK_RELEASES). The renderer renders data: URLs directly (no media proxy).
  ipcMain.handle(CHANNELS.DISCOGRAPHY.UPLOAD_ARTWORK, async (event, accountId, releaseId) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.DISCOGRAPHY.UPLOAD_ARTWORK, roRefusal);
    validateAccountId(accountId);
    let id;
    try {
      id = validateReleaseId(releaseId);
    } catch (err) {
      return { error: err.message };
    }

    const win = BrowserWindow.fromWebContents(event.sender);
    const { filePaths, canceled } = await dialog.showOpenDialog(win, {
      title: 'Choose cover image',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
    });
    if (canceled || !filePaths || filePaths.length === 0) return { ok: false, canceled: true };

    const filePath = filePaths[0];
    let buf;
    try {
      const MAX_BYTES = 3 * 1024 * 1024; // 3 MB — guards the inline data: URL size in payload_json
      const stat = fs.statSync(filePath);
      if (stat.size > MAX_BYTES) return { error: 'Image too large (max 3 MB). Pick a smaller file.' };
      buf = fs.readFileSync(filePath);
    } catch (err) {
      return { error: `Could not read image: ${err.message}` };
    }

    const ext = path.extname(filePath).toLowerCase().replace('.', '');
    const mime = ext === 'png' ? 'image/png'
      : ext === 'webp' ? 'image/webp'
      : ext === 'gif' ? 'image/gif'
      : 'image/jpeg';
    const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;

    const { setReleaseArtwork } = require('./v2/write-models/releases');
    const res = await withLock(LOCK_RELEASES(accountId), () =>
      setReleaseArtwork({ accountId, releaseId: id, artworkUrl: dataUrl }));
    if (!res || !res.ok) return { error: 'Could not save cover (release not found).' };
    return { ok: true, artworkUrl: dataUrl };
  });

  // ─── ORG IDENTITY — name/avatar/accent (S8 D2, DESIGN-SPEC §4.8) ───────────
  // GET is open to any role (members see read-only identity, per D2). SET and
  // AVATAR_PICK are admin-only: every mutating handler re-checks
  // resolveLocalRole(db) itself via the SHIPPED _requireAdminOrForbidden
  // (electron/team/ipc-handlers.js) — the exact same function the TEAM.ADMIN_*
  // channels use, reused rather than re-implemented so there is only ever one
  // admin gate to audit. Writes go through the shipped v2/write-models/orgs.js
  // setOrgIdentity. Avatar upload mirrors DISCOGRAPHY.UPLOAD_ARTWORK exactly
  // (dialog + image-extension filter + 3MB cap + data: URL) — never the MEDIA
  // remote-fetch proxy, since an org avatar is a local file pick, not a URL.

  ipcMain.handle(CHANNELS.ORG.IDENTITY_GET, (event) => {
    validateSender(event);
    const { loadOrgIdentity } = require('./v2/read-models/org-identity-read-model');
    return loadOrgIdentity();
  });

  ipcMain.handle(CHANNELS.ORG.IDENTITY_SET, async (event, payload) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.ORG.IDENTITY_SET, roRefusal);
    const { getDbSafe } = require('./v2/db/helpers/db-safe');
    const forbidden = _requireAdminOrForbidden(getDbSafe);
    if (forbidden) return forbidden;

    let clean;
    try {
      clean = validateOrgIdentityPayload(payload);
    } catch (err) {
      return { error: err.message };
    }

    const { resolveCurrentOrgId } = require('./v2/read-models/org-identity-read-model');
    const db = getDbSafe();
    const orgId = db ? resolveCurrentOrgId(db) : null;
    if (!orgId) return { error: 'No organization exists yet — pair a device in Data → Devices to create one.' };

    const { setOrgIdentity } = require('./v2/write-models/orgs');
    const res = await withLock(LOCK_ORG_IDENTITY, () => setOrgIdentity({ orgId, ...clean }));
    if (!res) return { error: 'Database unavailable' };
    if (!res.ok) return { error: res.reason === 'not-found' ? 'Organization not found.' : 'Could not save organization identity.' };

    const { loadOrgIdentity } = require('./v2/read-models/org-identity-read-model');
    return loadOrgIdentity();
  });

  ipcMain.handle(CHANNELS.ORG.AVATAR_PICK, async (event) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.ORG.AVATAR_PICK, roRefusal);
    const { getDbSafe } = require('./v2/db/helpers/db-safe');
    const forbidden = _requireAdminOrForbidden(getDbSafe);
    if (forbidden) return forbidden;

    const { resolveCurrentOrgId } = require('./v2/read-models/org-identity-read-model');
    const db = getDbSafe();
    const orgId = db ? resolveCurrentOrgId(db) : null;
    if (!orgId) return { error: 'No organization exists yet — pair a device in Data → Devices to create one.' };

    const win = BrowserWindow.fromWebContents(event.sender);
    const { filePaths, canceled } = await dialog.showOpenDialog(win, {
      title: 'Choose organization avatar',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
    });
    if (canceled || !filePaths || filePaths.length === 0) return { ok: false, canceled: true };

    const filePath = filePaths[0];
    let buf;
    try {
      const MAX_BYTES = 3 * 1024 * 1024; // 3 MB — same cap as DISCOGRAPHY.UPLOAD_ARTWORK
      const stat = fs.statSync(filePath);
      if (stat.size > MAX_BYTES) return { error: 'Image too large (max 3 MB). Pick a smaller file.' };
      buf = fs.readFileSync(filePath);
    } catch (err) {
      return { error: `Could not read image: ${err.message}` };
    }

    const ext = path.extname(filePath).toLowerCase().replace('.', '');
    const mime = ext === 'png' ? 'image/png'
      : ext === 'webp' ? 'image/webp'
      : ext === 'gif' ? 'image/gif'
      : 'image/jpeg';
    const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;

    const { setOrgIdentity } = require('./v2/write-models/orgs');
    const res = await withLock(LOCK_ORG_IDENTITY, () => setOrgIdentity({ orgId, avatarPath: dataUrl }));
    if (!res || !res.ok) return { error: 'Could not save avatar (organization not found).' };
    return { ok: true, avatarPath: dataUrl };
  });

  // ─── RELEASE GROUPS — manual album/EP rollups over the discography ─────────
  // The write model returns { ok:false, code } for semantic guard violations;
  // map each code to a renderer-facing message here so the modal can show it.

  const RELEASE_GROUP_ERRORS = {
    'too-few-members':        'A group needs at least 2 releases.',
    'unknown-member':         'One of the selected releases was not found.',
    'member-is-group':        'An album or EP cannot be grouped inside another group.',
    'member-already-grouped': 'A selected release is already part of another album or EP.',
    'not-a-group':            'That release is not an album/EP group.',
  };

  ipcMain.handle(CHANNELS.V2.RELEASE_GROUP_CREATE, async (event, accountId, payload) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.V2.RELEASE_GROUP_CREATE, roRefusal);
    validateAccountId(accountId);
    let data;
    try {
      data = validateReleaseGroupPayload(payload);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { createReleaseGroup } = require('./v2/write-models/release-groups');
      const result = await withLock(LOCK_RELEASES(accountId), () =>
        createReleaseGroup({
          accountId,
          title: data.title,
          releaseType: data.releaseType,
          releaseDate: data.releaseDate,
          memberReleaseIds: data.memberReleaseIds,
        }));
      if (!result) return { error: 'Database unavailable' };
      if (!result.ok) return { error: RELEASE_GROUP_ERRORS[result.code] || 'Could not create the group.' };
      return { ok: true, group: { id: result.id, memberCount: result.memberCount } };
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.V2.RELEASE_GROUP_DISSOLVE, async (event, accountId, groupId) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.V2.RELEASE_GROUP_DISSOLVE, roRefusal);
    validateAccountId(accountId);
    let id;
    try {
      id = validateReleaseId(groupId);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { dissolveGroup } = require('./v2/write-models/release-groups');
      const result = await withLock(LOCK_RELEASES(accountId), () =>
        dissolveGroup({ accountId, groupId: id }));
      if (!result) return { error: 'Database unavailable' };
      if (!result.ok) return { error: RELEASE_GROUP_ERRORS[result.code] || 'Could not dissolve the group.' };
      return { ok: true, removed: result.removed };
    } catch (err) {
      return { error: err.message };
    }
  });

  // ─── COVERS — automatic release cover-art chain (owner approval 2026-09-27) ─
  // manual > capture > lookup priority chain lives in electron/covers/
  // auto-cover.js. FIND_NOW is the only handler that makes a network request
  // (one iTunes Search API GET) and is gated to writer Macs via the same
  // evidence-writer check the scheduled-capture path uses (SD-60) — a reader
  // Mac gets a clean refusal, never a silent no-op that looks like success.

  ipcMain.handle(CHANNELS.V2.COVER_FIND_NOW, async (event, accountId, releaseId) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.V2.COVER_FIND_NOW, roRefusal);
    validateAccountId(accountId);
    const id = validateReleaseId(releaseId);
    const gate = (() => {
      try { return _scheduledCaptureWriterGate(); } catch (_) { return { allow: true }; }
    })();
    if (!gate.allow) return { error: 'This Mac is not the designated evidence writer; automatic cover lookup only runs on the writer Mac.' };
    try {
      const { getDbSafe } = require('./v2/db/helpers/db-safe');
      const db = getDbSafe();
      if (!db) return { error: 'Database unavailable' };
      const row = db.prepare('SELECT id, title, release_type, release_date, payload_json FROM releases WHERE id = ? AND account_id = ?').get(id, accountId);
      if (!row) return { error: 'Release not found' };
      const account = db.prepare('SELECT name FROM accounts WHERE id = ?').get(accountId);
      const { runLookupForRelease } = require('./covers/auto-cover');
      const payload = (() => { try { return JSON.parse(row.payload_json || '{}') || {}; } catch (_) { return {}; } })();
      const result = await withLock(LOCK_RELEASES(accountId), () => runLookupForRelease({
        accountId, db,
        release: { id: row.id, title: row.title, release_type: row.release_type, release_date: row.release_date, artistName: account && account.name, isrc: payload.isrc || null },
        fetchImpl: fetch,
        userDataDir: app.getPath('userData'),
      }));
      return result;
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.V2.COVER_REJECT, (event, accountId, releaseId) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.V2.COVER_REJECT, roRefusal);
    validateAccountId(accountId);
    const id = validateReleaseId(releaseId);
    try {
      const { rejectCover } = require('./covers/auto-cover');
      const result = rejectCover({ accountId, releaseId: id });
      if (!result) return { error: 'Release not found' };
      return result;
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.V2.COVER_APPLY_SUGGESTED, (event, accountId, releaseId) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.V2.COVER_APPLY_SUGGESTED, roRefusal);
    validateAccountId(accountId);
    const id = validateReleaseId(releaseId);
    try {
      const { applySuggestedCover } = require('./covers/auto-cover');
      const result = applySuggestedCover({ accountId, releaseId: id });
      if (!result) return { error: 'Release not found' };
      return result;
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.V2.COVER_LIST_AUTO, (event, accountId) => {
    validateSender(event);
    if (accountId != null) validateAccountId(accountId);
    try {
      const { getDbSafe } = require('./v2/db/helpers/db-safe');
      const db = getDbSafe();
      if (!db) return { rows: [] };
      const rows = (accountId
        ? db.prepare('SELECT id, title, payload_json FROM releases WHERE account_id = ?').all(accountId)
        : db.prepare('SELECT id, title, payload_json FROM releases').all()
      ).map((r) => {
        let p = {};
        try { p = JSON.parse(r.payload_json || '{}') || {}; } catch (_) { p = {}; }
        return p.artworkSource && p.artworkSource !== 'manual'
          ? { releaseId: r.id, title: r.title, artworkSource: p.artworkSource, artworkAt: p.artworkAt || null }
          : null;
      }).filter(Boolean).sort((a, b) => String(b.artworkAt).localeCompare(String(a.artworkAt)));
      return { rows };
    } catch (err) {
      return { error: err.message };
    }
  });

  // ─── HEALTH — collection & system health screen (release 3.6) ──────────────

  // v2:health:load — assemble the full HealthVM cheaply:
  //   - DB query (attention groups + timeline + counts + lastCollection) via B1
  //   - Session probes (file reads only) via runSessionProbes
  //   - Connection statuses (secret store read) via runConnectionProbes
  // Never throws to the renderer — catches all errors and returns a safe result.
  ipcMain.handle(CHANNELS.V2.HEALTH_LOAD, (event, opts) => {
    validateSender(event);
    let clean;
    try {
      clean = validateHealthLoadOpts(opts);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { buildHealthVM } = require('./v2/read-models/health-read-model');
      const { runSessionProbes, runConnectionProbes } = require('./health/diagnostics');

      const userDataPath = app.getPath('userData');
      const settings = store.loadSettings();

      // Derive secret-store lazily — same pattern as the connections handlers.
      let secretStore = null;
      try { secretStore = createSecretStore(); } catch (_) { /* unavailable in tests */ }

      let sessions = null;
      try { sessions = runSessionProbes(userDataPath); } catch (_) { /* never crash health load */ }

      let connections = null;
      try { connections = runConnectionProbes(secretStore, settings); } catch (_) { /* never crash health load */ }

      return buildHealthVM(clean, { sessions, connections });
    } catch (err) {
      log.error('[health] v2:health:load failed:', err.message);
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.HEALTH.CHECK_RUN, async (event) => {
    validateSender(event);
    try {
      const { runHealthCheck } = require('./health/diagnostics');
      const userDataPath = app.getPath('userData');
      const settings = store.loadSettings();
      let secretStore = null;
      try { secretStore = createSecretStore(); } catch (_) { /* unavailable */ }
      return await runHealthCheck({ userDataPath, settings, opts: { secretStore } });
    } catch (err) {
      log.error('[health] health:check:run failed:', err.message);
      return { error: err.message };
    }
  });

  // v2:health:ackEvents — acknowledge specific health_events by id (restored
  // 2026-09-30 for the Connections Site changes Dismiss). Broadcasts so every
  // open window re-pulls the calmed counts.
  ipcMain.handle(CHANNELS.V2.HEALTH_ACK_EVENTS, (event, payload) => {
    validateSender(event);
    const rsRefusal = _restoreRefusal();
    if (rsRefusal) return rsRefusal;
    let clean;
    try {
      clean = validateHealthAckEventsPayload(payload);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { acknowledgeHealthEvents } = require('./v2/write-models/health-events');
      const result = acknowledgeHealthEvents({ ids: clean.ids });
      if (result === null) return { error: 'Database unavailable' };
      _broadcastActivityFromMain('health-ack');
      return result;
    } catch (err) {
      log.error('[health] ackEvents failed:', err.message);
      return { error: err.message };
    }
  });

  // HEALTH_ACK_ALL handler removed (2026-09-24 optimize-16 C2) — zero renderer callers.

  // OUTBOX_DEAD_LETTERS handler removed 2026-08-31 (IPC reaping) — channel had zero renderer callers.

  // v2:sync:status — OS-P4.5 sync engine state. READ-ONLY, no arguments.
  ipcMain.handle(CHANNELS.V2.SYNC_STATUS, (event, ...args) => {
    validateSender(event);
    try {
      _validateSyncNoArgs(args);
    } catch (err) {
      return { error: err.message };
    }
    // FU-SY-6 GATE 5 — the status read. This channel is allowed to ANSWER while
    // sync is off, because a status surface that goes blank teaches nothing;
    // what it may never do is answer 'synced'. The disabled status carries the
    // real shape with every count at zero AND a typed `error`, so nothing
    // downstream can mistake it for a healthy engine at rest.
    if (!_inappSyncEnabled()) return _inappSyncDisabledStatus();
    try {
      const driver = _getSyncDriver(_syncSecretStore());
      if (!driver) return { error: 'Database unavailable' };
      return driver.getStatus();
    } catch (err) {
      log.error('[sync] status failed:', err.message);
      return { error: err.message };
    }
  });

  // v2:sync:runOnce — one push half + one pull half on the driver singleton.
  // No arguments: the wiring is the main process's, never the renderer's. A
  // device with no live session, a refused relay config, or a pull-only role
  // all come back as TYPED SKIPS inside the summary — never as an exception.
  //
  // Routed through `_syncRunGate.run()`, NEVER `_performSyncRunOnce` directly
  // (luna r1 F1): if the after-scrape cadence already has a cycle in flight,
  // this press JOINS it and answers with that cycle's summary rather than
  // starting a second, concurrent run over the same outbox.
  ipcMain.handle(CHANNELS.V2.SYNC_RUN_ONCE, async (event, ...args) => {
    validateSender(event);
    const rsRefusal = _restoreRefusal();
    if (rsRefusal) return rsRefusal;
    try {
      _validateSyncNoArgs(args);
    } catch (err) {
      return { error: err.message };
    }
    // FU-SY-6 GATE 6 — the manual run. Routed through the gate on purpose even
    // when disabled: `_performSyncRunOnce` owns the disabled branch, so one
    // decision serves both this press and the after-scrape cadence, and the
    // refusal still INVALIDATES `_lastSyncOutcome` rather than leaving a stale
    // green proof that `identity:migrate` could spend.
    // 1.7: with editionSync on, "Sync now" is the edition press (writer publishes,
    // reader checks); the old observation cycle stays reachable when it is off.
    if (_editionHost && _editionHost.isRunning()) {
      try {
        const res = await _editionHost.syncNow();
        const bad = !res || res.status === 'error' || res.status === 'refused';
        const half = bad
          ? { outcome: 'failed', detail: (res && (res.code || res.reason)) || 'edition sync failed' }
          : (res.status === 'skipped'
            ? { outcome: 'skipped', detail: res.reason || 'skipped' }
            : { outcome: 'ok' });
        const other = { outcome: 'skipped', detail: 'handled by edition sync' };
        return { edition: res, push: half, pull: other };
      } catch (err) {
        return { error: (err && err.message) || 'edition sync failed' };
      }
    }
    // 1.7 (owner 2026-09-30): the old observation push is OFF for v1. With the
    // edition service not running, only settings.observationDrain === true lets
    // this press push observations; otherwise a typed "sync off" answer.
    if (_inappSyncEnabled() && !_observationDrainOn()) return _syncOffEnvelope();
    return _syncRunGate.run();
  });

  // ─── DATA FIXES — destructive mutations guarded by scrape-gate + backup ─────

  // v2:fixes:deleteReleases — delete release rows + all dependent data.
  // Wrapped in withAccountQuiesced so in-flight scrapes finish first.
  ipcMain.handle(CHANNELS.V2.FIXES_DELETE_RELEASES, async (event, payload) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.V2.FIXES_DELETE_RELEASES, roRefusal);
    let clean;
    try {
      clean = validateDeleteReleasesPayload(payload);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { withAccountQuiesced } = require('./scrape-gate');
      const { deleteReleases } = require('./v2/write-models/data-fixes');
      // Hold LOCK_RELEASES inside the quiesce so a concurrent CSV/sync
      // commitImport (which also takes LOCK_RELEASES) cannot interleave and
      // delete just-imported rows / resurrect tombstoned ones. (DEEP-013;
      // S1 adds the isReleaseTombstoned check on the import side.)
      return await withAccountQuiesced(clean.accountId, () =>
        withLock(LOCK_RELEASES(clean.accountId), () =>
          deleteReleases({ accountId: clean.accountId, releaseIds: clean.releaseIds })));
    } catch (err) {
      log.error('[fixes] deleteReleases failed:', err.message);
      return { error: err.message };
    }
  });

  // v2:fixes:deletePitchRows — delete pitch_submissions rows.
  // Wrapped in withAccountQuiesced so in-flight scrapes finish first.
  ipcMain.handle(CHANNELS.V2.FIXES_DELETE_PITCH_ROWS, async (event, payload) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.V2.FIXES_DELETE_PITCH_ROWS, roRefusal);
    let clean;
    try {
      clean = validateDeletePitchRowsPayload(payload);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { withAccountQuiesced } = require('./scrape-gate');
      const { deletePitchRows } = require('./v2/write-models/data-fixes');
      const res = await withAccountQuiesced(clean.accountId, () =>
        _ownerToolUnderLease({ service: 'pitches', accountId: clean.accountId, label: 'pitch delete' },
          () => deletePitchRows({ accountId: clean.accountId, pitchIds: clean.pitchIds })));
      if (res && res.ok) _notifyEditionDataChanged();
      return res;
    } catch (err) {
      log.error('[fixes] deletePitchRows failed:', err.message);
      return { error: err.message };
    }
  });

  // v2:fixes:reassignPitchRows — move pitch_submissions from one account to another.
  // Quiesced on fromAccountId (the account being drained).
  ipcMain.handle(CHANNELS.V2.FIXES_REASSIGN_PITCH_ROWS, async (event, payload) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.V2.FIXES_REASSIGN_PITCH_ROWS, roRefusal);
    let clean;
    try {
      clean = validateReassignPitchRowsPayload(payload);
    } catch (err) {
      return { error: err.message };
    }
    try {
      // Two artists' pitches partitions in one step: under both artists' leases (review F4).
      // Review 9 F1: BOTH artists quiesced, through the owner-tool mutex.
      const { reassignPitchRows } = require('./v2/write-models/data-fixes');
      const res = await _ownerToolLocked([clean.fromAccountId, clean.toAccountId], 'Moving pitches to another artist', () =>
        _ownerToolUnderLeases({ accountIds: [clean.toAccountId, clean.fromAccountId], label: 'Moving pitches to another artist', tool: 'pitch_move',
          args: { fromAccountId: clean.fromAccountId, toAccountId: clean.toAccountId, pitchIds: clean.pitchIds } }, () =>
          reassignPitchRows({
            fromAccountId: clean.fromAccountId,
            toAccountId: clean.toAccountId,
            pitchIds: clean.pitchIds,
          })));
      if (res && res.ok) _notifyEditionDataChanged();
      return res;
    } catch (err) {
      log.error('[fixes] reassignPitchRows failed:', err.message);
      return { error: err.message };
    }
  });

  // v2:fixes:restorePitchRows — 1.6 B5 Undo for deletePitchRows. Backup +
  // one transaction + data_change_log live in the write-model.
  ipcMain.handle(CHANNELS.V2.FIXES_RESTORE_PITCH_ROWS, async (event, payload) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.V2.FIXES_RESTORE_PITCH_ROWS, roRefusal);
    let clean;
    try {
      clean = validateRestorePitchRowsPayload(payload);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { restoreDeletedPitchRows } = require('./v2/write-models/data-tools');
      const res = await _ownerToolUnderLease({ service: 'pitches', accountId: _pitchRestoreAccount(clean.undoToken), label: 'pitch restore' },
        () => restoreDeletedPitchRows(clean));
      if (res && res.ok) _notifyEditionDataChanged();
      return res;
    } catch (err) {
      log.error('[fixes] restorePitchRows failed:', err.message);
      return { error: err.message };
    }
  });

  // ─── 1.6 B5 TOOLS — correct a number (D18 corrections ledger, 063) ────────
  // Quiesced on the account so a running capture never interleaves with the
  // override write. The write-model takes the backup, runs one transaction
  // and logs to data_change_log.
  ipcMain.handle(CHANNELS.V2.TOOLS_CORRECT_NUMBER, async (event, payload) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.V2.TOOLS_CORRECT_NUMBER, roRefusal);
    let clean;
    try {
      clean = validateCorrectNumberPayload(payload);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { withAccountQuiesced } = require('./scrape-gate');
      const { correctNumber } = require('./v2/write-models/data-tools');
      const res = await withAccountQuiesced(clean.accountId, () => correctNumber(clean));
      if (res && res.ok) _notifyEditionDataChanged();
      return res;
    } catch (err) {
      log.error('[tools] correctNumber failed:', err.message);
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.V2.TOOLS_UNDO_CORRECTION, async (event, payload) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.V2.TOOLS_UNDO_CORRECTION, roRefusal);
    let clean;
    try {
      clean = validateUndoCorrectionPayload(payload);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { undoCorrection } = require('./v2/write-models/data-tools');
      const res = await undoCorrection(clean);
      if (res && res.ok && !res.alreadyReverted) _notifyEditionDataChanged();
      return res;
    } catch (err) {
      log.error('[tools] undoCorrection failed:', err.message);
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.V2.TOOLS_LIST_CORRECTIONS, (event, payload) => {
    validateSender(event);
    let clean;
    try {
      clean = validateListCorrectionsPayload(payload);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { listValueCorrections } = require('./v2/write-models/data-tools');
      return listValueCorrections(clean);
    } catch (err) {
      log.error('[tools] listCorrections failed:', err.message);
      return { error: err.message };
    }
  });

  // ─── 1.6 B5 TOOLS — merge duplicate artists / move one account ───────────
  // Previews are READ-ONLY and share the executor's planner, so the counts the
  // owner confirms are the counts that move. Writes run with BOTH artists
  // quiesced (no capture interleaves); the write-model takes the pre-fix
  // backup, one transaction + data_change_log, then accounts.json.
  const _toolHandler = (validator, label, run, { write = false, guard = write, requirePlanKey = false, channel = null } = {}) => async (event, payload) => {
    validateSender(event);
    if (guard) {
      const roRefusal = _ownerToolReaderRefusal();
      if (roRefusal) return _readerRefusalFor(channel, roRefusal);
    }
    let clean;
    try {
      clean = validator(payload);
    } catch (err) {
      return { error: err.message };
    }
    // Execute only what the owner previewed: the preview's planKey is required.
    if (requirePlanKey && !clean.planKey) return { error: 'Invalid planKey' };
    // "Keep <B>'s readings for those days" (merge only; plain boolean).
    if (payload && typeof payload === 'object' && payload.keepTarget === true) clean.keepTarget = true;
    try {
      const res = await run(clean);
      if (write && res && res.ok && !res.alreadyUndone) _notifyEditionDataChanged();
      return res;
    } catch (err) {
      log.error(`[tools] ${label} failed:`, err.message);
      return { error: err.message };
    }
  };
  const _artistTools = () => require('./v2/write-models/artist-merge');
  // Review 9 F1: the owner-tool mutex first, then both artists (+ the pending
  // bundle's) in one sorted acquisition.
  const _quiescedPair = (a, b, fn) => _ownerToolLocked([a, b], 'Undoing a merge or move', fn);
  // A merge or a move: both artists (+ the pending bundle's) locked, then one bundle.
  const _lockedArtistTool = (c, label, tool, run) => _ownerToolLocked([c.fromId, c.toId], label,
    () => _ownerToolUnderLeases({ accountIds: [c.toId, c.fromId], label, tool, args: c }, run));
  // An Undo moves rows between the two artists its token names: it runs under
  // their leases exactly like the merge / move it undoes (review F4).
  const _artistUndoIds = (tok) => {
    let t = null;
    try { t = _artistTools().undoTargets(tok); } catch (_) { t = null; }
    return t && typeof t === 'object' ? [t.fromId, t.toId].filter(Boolean) : [];
  };
  ipcMain.handle(CHANNELS.V2.TOOLS_PREVIEW_MERGE, _toolHandler(validateMergeArtistsPayload, 'previewMerge',
    (c) => _artistTools().previewMergeArtists(c), { guard: true }));
  ipcMain.handle(CHANNELS.V2.TOOLS_MERGE_ARTISTS, _toolHandler(validateMergeArtistsPayload, 'mergeArtists',
    (c) => _lockedArtistTool(c, 'Merging artists', 'merge', () => _artistTools().mergeArtists(c)), { write: true, requirePlanKey: true, channel: CHANNELS.V2.TOOLS_MERGE_ARTISTS }));
  ipcMain.handle(CHANNELS.V2.TOOLS_PREVIEW_MOVE, _toolHandler(validateMoveAccountPayload, 'previewMoveAccount',
    (c) => _artistTools().previewMoveAccount(c), { guard: true }));
  ipcMain.handle(CHANNELS.V2.TOOLS_MOVE_ACCOUNT, _toolHandler(validateMoveAccountPayload, 'moveAccount',
    (c) => _lockedArtistTool(c, 'Moving an account to another artist', 'move', () => _artistTools().moveAccount(c)), { write: true, requirePlanKey: true, channel: CHANNELS.V2.TOOLS_MOVE_ACCOUNT }));
  // fix16 w-ipc (merge-move-r1-3): an Undo moves rows between the same two
  // artists, so it quiesces both first, exactly like the merge or move it undoes.
  ipcMain.handle(CHANNELS.V2.TOOLS_UNDO_ARTIST_TOOL, _toolHandler(validateArtistToolUndoPayload, 'undoArtistTool',
    (c) => _undoArtistToolQuiesced(c.undoToken, (tok) => _artistTools().undoTargets(tok), _quiescedPair,
      () => _ownerToolUnderLeases({ accountIds: _artistUndoIds(c.undoToken), label: 'Undoing a merge or move', tool: 'undo', args: { undoToken: c.undoToken } },
        () => _artistTools().undoArtistTool(c))), { write: true, channel: CHANNELS.V2.TOOLS_UNDO_ARTIST_TOOL }));
  ipcMain.handle(CHANNELS.V2.TOOLS_ARTIST_TOOL_HISTORY, _toolHandler(validateArtistToolHistoryPayload, 'artistToolHistory',
    (c) => _artistTools().listArtistToolHistory(c)));

  // ─── SHEETS — Google Sheets sync (Bug 6.6) ────────────────────────────────
  ipcMain.handle(CHANNELS.SHEETS.LOAD_CONFIG, (event) => {
    validateSender(event);
    const settings = store.loadSettings();
    const { readSheetsSyncState } = require('./sheets-sync-state');
    return {
      serviceAccountJsonPath: settings.sheetsServiceAccountJsonPath || '',
      spreadsheetId: settings.sheetsSpreadsheetId || '',
      autoSyncEnabled: !!settings.sheetsAutoSyncEnabled,
      // Alias for the renderer, which reads `config.autoSync` (its internal key) for the
      // toggle state. Without this the slider rendered "off" even when auto-sync was on.
      autoSync: !!settings.sheetsAutoSyncEnabled,
      // Persisted last auto/manual sync status so the settings UI can surface a
      // "Last sync failed …" line (fix #9). null until the first real sync.
      lastSync: readSheetsSyncState(),
    };
  });

  ipcMain.handle(CHANNELS.SHEETS.SAVE_CONFIG, async (event, cfg) => {
    validateSender(event);
    if (!cfg || typeof cfg !== 'object') return { error: 'invalid config' };
    const patch = {};
    if (typeof cfg.serviceAccountJsonPath === 'string') {
      patch.sheetsServiceAccountJsonPath = cfg.serviceAccountJsonPath;
    }
    if (typeof cfg.spreadsheetId === 'string') {
      patch.sheetsSpreadsheetId = cfg.spreadsheetId;
    }
    if (typeof cfg.autoSyncEnabled === 'boolean') {
      patch.sheetsAutoSyncEnabled = cfg.autoSyncEnabled;
    }
    try {
      const sanitized = validateSettingsPatch(patch);
      // savePartialSettings is locked + atomic — avoids stale-revision race vs
      // concurrent settings writes from other handlers.
      await store.savePartialSettings(sanitized);
      return { ok: true };
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.SHEETS.TEST_CONNECTION, async (event) => {
    validateSender(event);
    const settings = store.loadSettings();
    const jsonPath = settings.sheetsServiceAccountJsonPath;
    const spreadsheetId = settings.sheetsSpreadsheetId;
    if (!jsonPath || !spreadsheetId) {
      return { success: false, error: 'Sheets not configured. Set service-account JSON path and spreadsheet ID first.' };
    }
    try {
      const { testConnection } = require('./sheets-writer');
      const result = await testConnection({ serviceAccountJsonPath: jsonPath, spreadsheetId });
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.SHEETS.SYNC, async (event, accountId) => {
    validateSender(event);
    if (accountId != null) validateAccountId(accountId);
    const settings = store.loadSettings();
    const jsonPath = settings.sheetsServiceAccountJsonPath;
    const spreadsheetId = settings.sheetsSpreadsheetId;
    if (!jsonPath || !spreadsheetId) {
      return { success: false, error: 'Sheets not configured.' };
    }
    try {
      const { runSheetsSync } = require('./sheets-sync');
      const { recordSheetsSync } = require('./sheets-sync-state');
      const results = await runSheetsSync({ accountId, serviceAccountJsonPath: jsonPath, spreadsheetId });
      recordSheetsSync({ accountId, results });
      return { ok: true, results };
    } catch (err) {
      try { require('./sheets-sync-state').recordSheetsSync({ accountId, error: err }); } catch (_) { /* best-effort */ }
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.SHEETS.AUTO_SYNC_TOGGLE, async (event, enabled) => {
    validateSender(event);
    try {
      const sanitized = validateSettingsPatch({ sheetsAutoSyncEnabled: !!enabled });
      // savePartialSettings is locked + atomic — avoids stale-revision race vs
      // concurrent settings writes from other handlers.
      await store.savePartialSettings(sanitized);
      return { ok: true };
    } catch (err) {
      return { error: err.message };
    }
  });

  // 2026-09-25 optimize-16 w1e: the first-sync dry run. READ-ONLY — builds
  // exactly what SHEETS.SYNC would write (previewSheetsSync) and returns only
  // the counts: no network, no writer, no sample rows cross the boundary.
  ipcMain.handle(CHANNELS.SHEETS.PREVIEW, (event, accountId) => {
    validateSender(event);
    try {
      if (accountId != null) validateAccountId(accountId);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const db = require('./v2/db/helpers/db-safe').getDbSafe();
      if (!db) return { error: 'The database is not available; nothing would be written.' };
      const { previewSheetsSync } = require('./sheets-sync');
      const p = previewSheetsSync(db, { accountId: accountId || null, sampleRows: 0 });
      return {
        ok: p.ok,
        generatedAt: p.generatedAt,
        tabs: (p.tabs || []).map((t) => ({ name: t.name, rowCount: t.rowCount, blankRows: t.blankRows })),
        postViews: (p.postViews || []).map((v) => ({ name: v.name, tables: v.tables, posts: v.posts })),
        problems: Array.isArray(p.problems) ? p.problems.slice(0, 20) : [],
        warnings: Array.isArray(p.warnings) ? p.warnings.slice(0, 20) : [],
      };
    } catch (err) {
      log.warn('[sheets:preview] failed:', err.message);
      return { error: err.message };
    }
  });

  // ─── MILESTONES — artist-scoped timeline events (W3) ─────────────────────

  ipcMain.handle(CHANNELS.MILESTONES.LIST, (event, accountId) => {
    validateSender(event);
    validateAccountId(accountId);
    // Read through the read model so the renderer gets the canonical camelCase
    // shape ({ id, date, label }) + honest-empty handling — NOT the write-model's
    // raw snake_case rows. The chart needs the full set (it window-filters), so
    // no limit is applied here.
    const { loadMilestones } = require('./v2/read-models/milestones-read-model');
    return {
      milestones: loadMilestones(accountId).milestones,
      // 1.6 · U22 — Apple for Artists milestones stored from passive captures.
      platformMilestones: require('./v2/read-models/capture-extras-read-model').loadPlatformMilestones(accountId),
    };
  });

  ipcMain.handle(CHANNELS.MILESTONES.CREATE, async (event, accountId, payload) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.MILESTONES.CREATE, roRefusal);
    validateAccountId(accountId);
    let data;
    try {
      data = validateMilestonePayload(payload);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { createMilestone } = require('./v2/write-models/milestones');
      const result = await withLock(LOCK_MILESTONES(accountId), () =>
        createMilestone({ accountId, date: data.date, label: data.label }));
      if (!result) return { error: 'Database unavailable' };
      return {
        ok: true,
        milestone: {
          id:            result.id,
          accountId:     result.accountId,
          milestoneDate: result.date,
          label:         result.label,
          createdAt:     result.createdAt,
        },
      };
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.MILESTONES.DELETE, async (event, accountId, id) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.MILESTONES.DELETE, roRefusal);
    validateAccountId(accountId);
    let milestoneId;
    try {
      milestoneId = validateMilestoneId(id);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { deleteMilestone } = require('./v2/write-models/milestones');
      const result = await withLock(LOCK_MILESTONES(accountId), () =>
        deleteMilestone(milestoneId));
      if (result === null) return { error: 'Database unavailable' };
      return { ok: true, removed: result.removed };
    } catch (err) {
      return { error: err.message };
    }
  });

  // ─── GOALS — artist-scoped goal tracking with live progress (§2 flagship) ──

  ipcMain.handle(CHANNELS.GOALS.LIST, (event, accountId, opts) => {
    validateSender(event);
    validateAccountId(accountId);
    // Read-only — no lock. personaId only scopes cadence contributing items, but it
    // is still sanitized at the boundary (control-char/path-traversal safe), matching
    // every other opts handler that accepts a personaId.
    let personaId = null;
    if (opts && typeof opts === 'object' && opts.personaId != null) {
      try { personaId = validatePersonaIdOpt(opts.personaId); } catch (_) { personaId = null; }
    }
    const { loadGoals } = require('./v2/read-models/goals-read-model');
    return loadGoals(accountId, personaId);
  });

  ipcMain.handle(CHANNELS.GOALS.CREATE, async (event, accountId, payload) => {
    validateSender(event);
    const rsRefusal = _restoreRefusal();
    if (rsRefusal) return rsRefusal;
    validateAccountId(accountId);
    let data;
    try {
      data = validateGoalPayload(payload);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { createGoal } = require('./v2/write-models/goals');
      // Baseline capture for metric goals happens INSIDE the lock (createGoal).
      const result = await withLock(LOCK_GOALS(accountId), () => createGoal({ accountId, ...data }));
      if (result === null) return { error: 'Database unavailable' };
      if (result.error) return { error: result.error };
      return { ok: true, goal: result.goal };
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.GOALS.ARCHIVE, async (event, accountId, id) => {
    validateSender(event);
    const rsRefusal = _restoreRefusal();
    if (rsRefusal) return rsRefusal;
    validateAccountId(accountId);
    let goalId;
    try {
      goalId = validateGoalId(id);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { archiveGoal } = require('./v2/write-models/goals');
      const result = await withLock(LOCK_GOALS(accountId), () => archiveGoal({ accountId, id: goalId }));
      if (result === null) return { error: 'Database unavailable' };
      return { ok: true, archived: result.archived };
    } catch (err) {
      return { error: err.message };
    }
  });

  // ─── INVESTIGATIONS — saved Explore questions (migration 047) ─────────────
  //
  // The stored record is the QUESTION (family + chips + the scope it was asked
  // under). No handler here computes or persists an answer: the renderer re-runs
  // the saved chips against the current captures every time the question is
  // opened or pinned. That is the contract Today's Explore-pin card prints its
  // figure under, and it is the reason no figure is stored.

  ipcMain.handle(CHANNELS.INVESTIGATIONS.LIST, (event, accountId) => {
    validateSender(event);
    validateAccountId(accountId);
    // Read-only — no lock.
    const { loadSavedInvestigations } = require('./v2/read-models/saved-investigations-read-model');
    return loadSavedInvestigations(accountId);
  });

  ipcMain.handle(CHANNELS.INVESTIGATIONS.SAVE, async (event, accountId, payload) => {
    validateSender(event);
    const rsRefusal = _restoreRefusal();
    if (rsRefusal) return rsRefusal;
    validateAccountId(accountId);
    let data;
    try {
      data = validateInvestigationPayload(payload);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { saveInvestigation } = require('./v2/write-models/saved-investigations');
      const result = await withLock(LOCK_INVESTIGATIONS(accountId), () => saveInvestigation({ accountId, ...data }));
      if (result === null) return { error: 'Database unavailable' };
      if (result.error) return { error: result.error };
      return { ok: true, investigation: result.investigation };
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.INVESTIGATIONS.RENAME, async (event, accountId, id, name) => {
    validateSender(event);
    const rsRefusal = _restoreRefusal();
    if (rsRefusal) return rsRefusal;
    validateAccountId(accountId);
    let invId;
    let invName;
    try {
      invId = validateInvestigationId(id);
      invName = validateInvestigationName(name);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { renameInvestigation } = require('./v2/write-models/saved-investigations');
      const result = await withLock(LOCK_INVESTIGATIONS(accountId), () => renameInvestigation({ accountId, id: invId, name: invName }));
      if (result === null) return { error: 'Database unavailable' };
      if (result.error) return { error: result.error };
      if (!result.renamed) return { error: 'That saved question no longer exists.' };
      // Re-read rather than echoing the input back, so the caller is handed the
      // row that is actually in the store.
      const { loadSavedInvestigation } = require('./v2/read-models/saved-investigations-read-model');
      return { ok: true, investigation: loadSavedInvestigation(accountId, invId) };
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.INVESTIGATIONS.DELETE, async (event, accountId, id) => {
    validateSender(event);
    const rsRefusal = _restoreRefusal();
    if (rsRefusal) return rsRefusal;
    validateAccountId(accountId);
    let invId;
    try {
      invId = validateInvestigationId(id);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { deleteInvestigation } = require('./v2/write-models/saved-investigations');
      const result = await withLock(LOCK_INVESTIGATIONS(accountId), () => deleteInvestigation({ accountId, id: invId }));
      if (result === null) return { error: 'Database unavailable' };
      return { ok: true, removed: result.removed };
    } catch (err) {
      return { error: err.message };
    }
  });

  // ─── REPORT COMPOSITIONS — saved Report recipes (migration 048) ───────────
  //
  // The stored record is the RECIPE (which sections, with which parameters,
  // under which scope). No handler here computes or persists a figure: COMPOSE
  // re-runs every section's read model at call time and returns document DATA.
  // That is the contract an exported PDF's as-of date rests on — a stored figure
  // could never be re-dated once it left the app.
  //
  // COMPOSE IS NOT AN EXPORT CHANNEL. The renderer turns this data into HTML and
  // hands it to the existing EXPORT.SAVE / EXPORT.COPY_LINK handlers below,
  // which own the save dialog, the offscreen PDF, the SpreadsheetML writer and
  // the export ledger. No second export pipeline exists.

  ipcMain.handle(CHANNELS.REPORT_COMPOSITIONS.LIST, (event, accountId) => {
    validateSender(event);
    validateAccountId(accountId);
    // Read-only — no lock.
    const { loadReportCompositions } = require('./v2/read-models/report-compositions-read-model');
    return loadReportCompositions(accountId);
  });

  ipcMain.handle(CHANNELS.REPORT_COMPOSITIONS.SAVE, async (event, accountId, payload) => {
    validateSender(event);
    const rsRefusal = _restoreRefusal();
    if (rsRefusal) return rsRefusal;
    validateAccountId(accountId);
    let data;
    try {
      data = validateCompositionPayload(payload);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { saveComposition } = require('./v2/write-models/report-compositions');
      const result = await withLock(LOCK_REPORT_COMPOSITIONS(accountId), () => saveComposition({ accountId, ...data }));
      if (result === null) return { error: 'Database unavailable' };
      if (result.error) return { error: result.error };
      return { ok: true, composition: result.composition };
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.REPORT_COMPOSITIONS.UPDATE, async (event, accountId, id, patch) => {
    validateSender(event);
    const rsRefusal = _restoreRefusal();
    if (rsRefusal) return rsRefusal;
    validateAccountId(accountId);
    let compId;
    let data;
    try {
      compId = validateCompositionId(id);
      data = validateCompositionPatch(patch);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { updateComposition } = require('./v2/write-models/report-compositions');
      const result = await withLock(LOCK_REPORT_COMPOSITIONS(accountId), () => updateComposition({ accountId, id: compId, ...data }));
      if (result === null) return { error: 'Database unavailable' };
      if (result.error) return { error: result.error };
      if (!result.updated) return { error: 'That saved composition no longer exists.' };
      const { loadReportComposition } = require('./v2/read-models/report-compositions-read-model');
      return { ok: true, composition: loadReportComposition(accountId, compId) };
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.REPORT_COMPOSITIONS.RENAME, async (event, accountId, id, name) => {
    validateSender(event);
    const rsRefusal = _restoreRefusal();
    if (rsRefusal) return rsRefusal;
    validateAccountId(accountId);
    let compId;
    let compName;
    try {
      compId = validateCompositionId(id);
      compName = validateCompositionName(name);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { renameComposition } = require('./v2/write-models/report-compositions');
      const result = await withLock(LOCK_REPORT_COMPOSITIONS(accountId), () => renameComposition({ accountId, id: compId, name: compName }));
      if (result === null) return { error: 'Database unavailable' };
      if (result.error) return { error: result.error };
      if (!result.renamed) return { error: 'That saved composition no longer exists.' };
      // Re-read rather than echoing the input back, so the caller is handed the
      // row that is actually in the store.
      const { loadReportComposition } = require('./v2/read-models/report-compositions-read-model');
      return { ok: true, composition: loadReportComposition(accountId, compId) };
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.REPORT_COMPOSITIONS.DELETE, async (event, accountId, id) => {
    validateSender(event);
    const rsRefusal = _restoreRefusal();
    if (rsRefusal) return rsRefusal;
    validateAccountId(accountId);
    let compId;
    try {
      compId = validateCompositionId(id);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { deleteComposition } = require('./v2/write-models/report-compositions');
      const result = await withLock(LOCK_REPORT_COMPOSITIONS(accountId), () => deleteComposition({ accountId, id: compId }));
      if (result === null) return { error: 'Database unavailable' };
      return { ok: true, removed: result.removed };
    } catch (err) {
      return { error: err.message };
    }
  });

  // The catalog is DATA — ids, labels, arc positions. It runs no read model and
  // touches no account, which is why it takes no accountId. Per-section
  // availability ("no pitching activity in this window") is a live claim and
  // comes from COMPOSE's per-section status, not from here.
  ipcMain.handle(CHANNELS.REPORT_COMPOSITIONS.CATALOG, (event) => {
    validateSender(event);
    const { reportCatalog } = require('./v2/report/compose');
    return reportCatalog();
  });

  ipcMain.handle(CHANNELS.REPORT_COMPOSITIONS.COMPOSE, (event, accountId, request) => {
    validateSender(event);
    validateAccountId(accountId);
    let req;
    try {
      req = validateComposeRequest(request);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { composeReport } = require('./v2/report/compose');
      // A saved recipe is RE-READ from the store rather than trusted from the
      // renderer: the scope a document prints must be the scope the store holds,
      // or a caller could compose under one persona and print another's line.
      if (req.compositionId) {
        const { loadReportComposition } = require('./v2/read-models/report-compositions-read-model');
        const saved = loadReportComposition(accountId, req.compositionId);
        if (!saved) return { error: 'That saved composition no longer exists.' };
        return composeReport({
          accountId,
          name: saved.name,
          preset: saved.preset,
          sections: saved.sections,
          personaId: saved.personaId,
          window: saved.window,
        });
      }
      return composeReport({ accountId, ...req });
    } catch (err) {
      return { error: err.message };
    }
  });

  // ─── JOURNAL — the owner's own notes per artist (migration 056) ──────────
  //
  // Plain text only, artist-scoped, never a figure. Each write is one
  // synchronous parameterized statement and there is no uniqueness rule to race
  // on, so — unlike INVESTIGATIONS — no per-account lock is taken. Writes return
  // the row RE-READ from the store, never the renderer's own input echoed back.

  ipcMain.handle(CHANNELS.JOURNAL.LIST, (event, accountId, opts) => {
    validateSender(event);
    validateAccountId(accountId);
    const { validateJournalListOpts } = require('./v2/write-models/journal');
    let query;
    try {
      query = validateJournalListOpts(opts);
    } catch (err) {
      return { error: err.message };
    }
    const { loadJournalNotes } = require('./v2/read-models/journal-read-model');
    return loadJournalNotes(accountId, query);
  });

  ipcMain.handle(CHANNELS.JOURNAL.CREATE, (event, accountId, payload) => {
    validateSender(event);
    const rsRefusal = _restoreRefusal();
    if (rsRefusal) return rsRefusal;
    validateAccountId(accountId);
    const { validateJournalCreate, createNote } = require('./v2/write-models/journal');
    let data;
    try {
      data = validateJournalCreate(payload);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const result = createNote({ accountId, ...data });
      if (result === null) return { error: 'Database unavailable' };
      if (result.error) return { error: result.error };
      const { loadJournalNote } = require('./v2/read-models/journal-read-model');
      return { ok: true, note: loadJournalNote(accountId, result.id) };
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.JOURNAL.UPDATE, (event, accountId, id, patch) => {
    validateSender(event);
    const rsRefusal = _restoreRefusal();
    if (rsRefusal) return rsRefusal;
    validateAccountId(accountId);
    const { validateJournalNoteId, validateJournalPatch, updateNote } = require('./v2/write-models/journal');
    let noteId;
    let data;
    try {
      noteId = validateJournalNoteId(id);
      data = validateJournalPatch(patch);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const result = updateNote({ accountId, id: noteId, patch: data });
      if (result === null) return { error: 'Database unavailable' };
      if (result.error) return { error: result.error };
      if (!result.updated) return { error: 'That note no longer exists.' };
      const { loadJournalNote } = require('./v2/read-models/journal-read-model');
      return { ok: true, note: loadJournalNote(accountId, noteId) };
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.JOURNAL.DELETE, (event, accountId, id) => {
    validateSender(event);
    const rsRefusal = _restoreRefusal();
    if (rsRefusal) return rsRefusal;
    validateAccountId(accountId);
    const { validateJournalNoteId, deleteNote } = require('./v2/write-models/journal');
    let noteId;
    try {
      noteId = validateJournalNoteId(id);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const result = deleteNote({ accountId, id: noteId });
      if (result === null) return { error: 'Database unavailable' };
      return { ok: true, removed: result.removed };
    } catch (err) {
      return { error: err.message };
    }
  });

  // ─── RELEASE_WINDOWS — the owner's per-release period (migration 059) ────
  //
  // optimize-16 w1e (unit 1.5). Reads go through the read model (state is
  // derived at read time; a window ends itself). SET/CLEAR validate first,
  // then run under a per-artist lock so a double-click can never race the
  // one-live-window UNIQUE index. Writes return the row RE-READ from the store.
  const LOCK_RELEASE_WINDOWS = (accountId) => `release-windows:${accountId}`;
  // Audit fix 2026-09-25 (L1): a malformed artist id or payload is a refusal
  // returned across the bridge — { error, code: 'E_INVALID' }, the Wave-1
  // shape — never a throw. validateSender still throws (a foreign frame).
  const _u15Invalid = (err) => ({ error: (err && err.message) || 'Invalid argument', code: 'E_INVALID' });

  ipcMain.handle(CHANNELS.RELEASE_WINDOWS.LIST, (event, accountId) => {
    validateSender(event);
    try { validateAccountId(accountId); } catch (err) { return _u15Invalid(err); }
    try {
      return require('./v2/read-models/release-windows-read-model').listReleaseWindows(accountId);
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.RELEASE_WINDOWS.GET, (event, accountId, releaseRef) => {
    validateSender(event);
    try { validateAccountId(accountId); } catch (err) { return _u15Invalid(err); }
    let ref;
    try {
      ref = require('./v2/write-models/release-windows').validateReleaseRef(releaseRef);
    } catch (err) {
      return _u15Invalid(err);
    }
    try {
      return require('./v2/read-models/release-windows-read-model').getReleaseWindow(accountId, ref);
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.RELEASE_WINDOWS.SET, async (event, accountId, payload) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.RELEASE_WINDOWS.SET, roRefusal);
    try { validateAccountId(accountId); } catch (err) { return _u15Invalid(err); }
    const { validateReleaseWindowSet, setReleaseWindow } = require('./v2/write-models/release-windows');
    let data;
    try {
      data = validateReleaseWindowSet(payload);
    } catch (err) {
      return _u15Invalid(err);
    }
    try {
      const result = await withLock(LOCK_RELEASE_WINDOWS(accountId), () => setReleaseWindow({ accountId, ...data }));
      if (result === null) return { error: 'Database unavailable' };
      if (result.error) return { error: result.error };
      const { getReleaseWindow } = require('./v2/read-models/release-windows-read-model');
      return { ok: true, window: getReleaseWindow(accountId, data.releaseRef).window };
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.RELEASE_WINDOWS.CLEAR, async (event, accountId, releaseRef) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.RELEASE_WINDOWS.CLEAR, roRefusal);
    try { validateAccountId(accountId); } catch (err) { return _u15Invalid(err); }
    const { validateReleaseRef, clearReleaseWindow } = require('./v2/write-models/release-windows');
    let ref;
    try {
      ref = validateReleaseRef(releaseRef);
    } catch (err) {
      return _u15Invalid(err);
    }
    try {
      const result = await withLock(LOCK_RELEASE_WINDOWS(accountId), () => clearReleaseWindow({ accountId, releaseRef: ref }));
      if (result === null) return { error: 'Database unavailable' };
      return { ok: true, cleared: result.cleared };
    } catch (err) {
      return { error: err.message };
    }
  });

  // ─── HIDDEN_SPANS — G-FB "Hide {span} on charts" (migration 059) ─────────
  //
  // DISPLAY-ONLY. No handler here deletes or writes a reading. HIDE accepts a
  // span only when it is exactly the copied-history detector's CURRENT span for
  // that account, so the renderer can never hide days it was not shown.
  ipcMain.handle(CHANNELS.HIDDEN_SPANS.LIST, (event, accountId) => {
    validateSender(event);
    try { validateAccountId(accountId); } catch (err) { return _u15Invalid(err); }
    try {
      return require('./v2/read-models/account-history-read-model').loadHiddenSpans(accountId);
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.HIDDEN_SPANS.HIDE, async (event, accountId, payload) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.HIDDEN_SPANS.HIDE, roRefusal);
    try { validateAccountId(accountId); } catch (err) { return _u15Invalid(err); }
    const { validateHiddenSpanHide, hideSpan } = require('./v2/write-models/chart-hidden-spans');
    let data;
    try {
      data = validateHiddenSpanHide(payload);
    } catch (err) {
      return _u15Invalid(err);
    }
    try {
      const { loadAccountHistory } = require('./v2/read-models/account-history-read-model');
      const h = loadAccountHistory(accountId, { collectors: false });
      const flag = (Array.isArray(h.flags) ? h.flags : []).find((f) => f.code === 'copied_history'
        && f.platformKey === data.platformKey && f.span
        && f.span.fromDay === data.fromDay && f.span.toDay === data.toDay);
      if (!flag) return { error: 'That history no longer looks copied, so nothing was hidden. Reopen the sheet to see it now.' };
      const detail = {
        matchesPlatformKey: flag.matchesPlatformKey,
        sameDates: flag.sameDates,
        sharedDates: flag.sharedDates,
        addedOn: flag.addedOn,
      };
      const result = await withLock(`hidden-spans:${accountId}`, () => hideSpan({ accountId, ...data, detail }));
      if (result === null) return { error: 'Database unavailable' };
      if (result.error) return { error: result.error };
      return { ok: true, id: result.id, created: result.created };
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.HIDDEN_SPANS.SHOW, async (event, accountId, id) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.HIDDEN_SPANS.SHOW, roRefusal);
    try { validateAccountId(accountId); } catch (err) { return _u15Invalid(err); }
    const { validateHiddenSpanId, showSpan } = require('./v2/write-models/chart-hidden-spans');
    let spanId;
    try {
      spanId = validateHiddenSpanId(id);
    } catch (err) {
      return _u15Invalid(err);
    }
    try {
      const result = await withLock(`hidden-spans:${accountId}`, () => showSpan({ accountId, id: spanId }));
      if (result === null) return { error: 'Database unavailable' };
      return { ok: true, shown: result.shown };
    } catch (err) {
      return { error: err.message };
    }
  });

  // ─── POST_GROUPS — "the same creative" (migration 055, optimize-16 w0-7) ──
  //
  // SUGGEST is a read (the shared matcher in _same-post-match.js); CREATE /
  // SPLIT / UNDO write the owner's decision through the post-group-overrides
  // write model, serialized per artist by LOCK_POST_GROUPS. Payload shape is
  // validated first (write-model validators, unknown keys dropped); the write
  // model then re-checks every post against the database (exists, belongs to
  // this artist, not deleted) inside one transaction, all-or-nothing. Errors
  // come back as { error, code } with the write model's stable E_POST_GROUP_*
  // code; nothing is thrown across the bridge.

  function _postGroupError(err) {
    return err && err.code ? { error: err.message, code: err.code } : { error: (err && err.message) || 'Post grouping failed' };
  }

  ipcMain.handle(CHANNELS.POST_GROUPS.SUGGEST, (event, accountId, opts) => {
    validateSender(event);
    validateAccountId(accountId);
    const clean = {};
    try {
      if (opts != null) {
        if (typeof opts !== 'object' || Array.isArray(opts)) throw new Error('Invalid post-groups:suggest opts');
        const personaId = validatePersonaIdOpt(opts.personaId);
        if (personaId != null) clean.personaId = personaId;
        if (opts.postId !== undefined && opts.postId !== null) clean.postId = validatePostId(opts.postId);
      }
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { loadCreativeSuggestions } = require('./v2/read-models/post-history-read-model');
      return loadCreativeSuggestions(accountId, clean);
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.POST_GROUPS.CREATE, async (event, accountId, payload) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.POST_GROUPS.CREATE, roRefusal);
    validateAccountId(accountId);
    const model = require('./v2/write-models/post-group-overrides');
    let data;
    try {
      data = model.validateCreateGroupPayload(payload);
    } catch (err) {
      return _postGroupError(err);
    }
    try {
      const { creativeGroupId } = require('./v2/read-models/_same-post-match');
      const groupId = data.groupId || creativeGroupId(data.postIds);
      const result = await withLock(LOCK_POST_GROUPS(accountId), () =>
        model.assignGroup(accountId, data.postIds, groupId, data.options));
      if (result === null) return { error: 'Database unavailable' };
      return result;
    } catch (err) {
      return _postGroupError(err);
    }
  });

  ipcMain.handle(CHANNELS.POST_GROUPS.SPLIT, async (event, accountId, payload) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.POST_GROUPS.SPLIT, roRefusal);
    validateAccountId(accountId);
    const model = require('./v2/write-models/post-group-overrides');
    let data;
    try {
      data = model.validateSplitPayload(payload);
    } catch (err) {
      return _postGroupError(err);
    }
    try {
      const result = await withLock(LOCK_POST_GROUPS(accountId), () =>
        model.assignSolo(accountId, data.postId, data.options));
      if (result === null) return { error: 'Database unavailable' };
      return result;
    } catch (err) {
      return _postGroupError(err);
    }
  });

  ipcMain.handle(CHANNELS.POST_GROUPS.UNDO, async (event, accountId, payload) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.POST_GROUPS.UNDO, roRefusal);
    validateAccountId(accountId);
    const model = require('./v2/write-models/post-group-overrides');
    let data;
    try {
      data = model.validateUndoPayload(payload);
    } catch (err) {
      return _postGroupError(err);
    }
    try {
      const result = await withLock(LOCK_POST_GROUPS(accountId), () =>
        model.undoOverrides(accountId, data.postIds));
      if (result === null) return { error: 'Database unavailable' };
      return result;
    } catch (err) {
      return _postGroupError(err);
    }
  });

  // 1.9 D Content Task 8: undo an ungroup. Puts back exactly the rows one
  // UNDO set aside (the write model refuses, writing nothing, when they changed
  // since). Local SQLite only, like CREATE / SPLIT / UNDO: no publish call here.
  ipcMain.handle(CHANNELS.POST_GROUPS.RESTORE, async (event, accountId, payload) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.POST_GROUPS.RESTORE, roRefusal);
    validateAccountId(accountId);
    const model = require('./v2/write-models/post-group-overrides');
    let data;
    try {
      data = model.validateRestorePayload(payload);
    } catch (err) {
      return _postGroupError(err);
    }
    try {
      const result = await withLock(LOCK_POST_GROUPS(accountId), () =>
        model.reviveOverrides(accountId, data.postIds, data.undoneAt));
      if (result === null) return { error: 'Database unavailable' };
      return result;
    } catch (err) {
      return _postGroupError(err);
    }
  });

  // ─── ATTRIBUTION — release-promo attribution v1 (migration 028) ───────────

  ipcMain.handle(CHANNELS.ATTRIBUTION.LINKED_POSTS, (event, accountId, releaseId) => {
    validateSender(event);
    validateAccountId(accountId);
    let rid;
    try {
      rid = validateReleaseId(releaseId);
    } catch (err) {
      return { error: err.message };
    }
    const { getLinkedPostsForRelease } = require('./v2/read-models/attribution-read-model');
    return { links: getLinkedPostsForRelease(accountId, rid) };
  });

  ipcMain.handle(CHANNELS.ATTRIBUTION.READOUT, (event, accountId, releaseId) => {
    validateSender(event);
    validateAccountId(accountId);
    let rid;
    try {
      rid = validateReleaseId(releaseId);
    } catch (err) {
      return { error: err.message };
    }
    const { getAttributionReadout } = require('./v2/read-models/attribution-read-model');
    return getAttributionReadout(accountId, rid);
  });

  ipcMain.handle(CHANNELS.ATTRIBUTION.OVERLAY, (event, accountId, releaseId, opts) => {
    validateSender(event);
    validateAccountId(accountId);
    let cleaned;
    try {
      cleaned = validateAttributionOverlayOpts(releaseId, opts);
    } catch (err) {
      return { error: err.message };
    }
    const { getPromoOverlay } = require('./v2/read-models/attribution-read-model');
    return {
      overlay: getPromoOverlay(accountId, cleaned.releaseId, {
        windowStart: cleaned.windowStart,
        windowEnd: cleaned.windowEnd,
      }),
    };
  });

  ipcMain.handle(CHANNELS.ATTRIBUTION.PROMO_PILLS, (event, accountId, postIds) => {
    validateSender(event);
    validateAccountId(accountId);
    let ids;
    try {
      ids = validateAttributionPostIdsBatch(postIds);
    } catch (err) {
      return { error: err.message };
    }
    const { getPromoPillsForPosts } = require('./v2/read-models/attribution-read-model');
    const map = getPromoPillsForPosts(accountId, ids);
    const pills = {};
    for (const [postId, pill] of map.entries()) pills[postId] = pill;
    return { pills };
  });

  ipcMain.handle(CHANNELS.ATTRIBUTION.SCAN, async (event, accountId, payload) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.ATTRIBUTION.SCAN, roRefusal);
    validateAccountId(accountId);
    let data;
    try {
      data = validateAttributionScanPayload(payload);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { scanAndLinkExactMatches } = require('./v2/write-models/post-release-links');
      const result = await withLock(LOCK_ATTRIBUTION(accountId), () =>
        scanAndLinkExactMatches({ accountId, releaseId: data.releaseId, marker: data.marker }));
      if (result === null) return { error: 'Database unavailable' };
      return result;
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.ATTRIBUTION.LINK, async (event, accountId, payload) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.ATTRIBUTION.LINK, roRefusal);
    validateAccountId(accountId);
    let data;
    try {
      data = validateAttributionLinkPayload(payload);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { linkPostToRelease } = require('./v2/write-models/post-release-links');
      const result = await withLock(LOCK_ATTRIBUTION(accountId), () => linkPostToRelease({
        accountId, postId: data.postId, releaseId: data.releaseId, matchType: 'manual', confidence: 1.0,
      }));
      if (result === null) return { error: 'Database unavailable' };
      return result;
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.ATTRIBUTION.UNDO, async (event, accountId, id) => {
    validateSender(event);
    const roRefusal = _ownerToolReaderRefusal();
    if (roRefusal) return _readerRefusalFor(CHANNELS.ATTRIBUTION.UNDO, roRefusal);
    validateAccountId(accountId);
    let linkId;
    try {
      linkId = validateAttributionLinkId(id);
    } catch (err) {
      return { error: err.message };
    }
    try {
      const { undoLink } = require('./v2/write-models/post-release-links');
      const result = await withLock(LOCK_ATTRIBUTION(accountId), () => undoLink({ accountId, id: linkId }));
      if (result === null) return { error: 'Database unavailable' };
      return result;
    } catch (err) {
      return { error: err.message };
    }
  });

  // RELINK handler removed 2026-08-31 (IPC reaping) — channel had zero renderer callers.

  // ─── COMPARE — on-the-fly cross-post / hashtag-cohort comparison (read-only) ──
  //
  // Request:  (accountId, { split, metric, platforms, hashtagA?, hashtagB? })
  // Response: { ok:true, data: CompareVM } | { ok:false, error, code }
  //
  // sort / exclusive / combinePlatforms / overrides are applied client-side in the
  // adapter — NOT sent over IPC. overrides is a Map (not structured-cloneable).

  ipcMain.handle(CHANNELS.COMPARE.LOAD, (event, accountId, opts) => {
    validateSender(event);
    validateAccountId(accountId);

    const VALID_SPLITS  = ['same-post', 'hashtag'];
    const { COMPARE_METRIC_KEYS } = require('./shared/compare-metrics');
    const ALLOW_PLATFORMS = ['tiktok', 'instagram', 'youtube', 'facebook']; // canonical four (G27)
    const VALID_SINCE_DAYS = new Set([7, 30, 90, 365]);

    const clean = {
      split:     'same-post',
      metric:    'total_engagement',
      platforms: [],
      hashtagA:  null,
      hashtagB:  null,
      sinceDays: null,
    };
    if (opts && typeof opts === 'object') {
      if (VALID_SPLITS.includes(opts.split))         clean.split  = opts.split;
      if (COMPARE_METRIC_KEYS.includes(opts.metric)) clean.metric = opts.metric;
      if (Array.isArray(opts.platforms))
        clean.platforms = opts.platforms.filter((p) => ALLOW_PLATFORMS.includes(p));
      if (typeof opts.hashtagA === 'string') clean.hashtagA = opts.hashtagA.slice(0, 200);
      if (typeof opts.hashtagB === 'string') clean.hashtagB = opts.hashtagB.slice(0, 200);
      if (typeof opts.personaId === 'string' && opts.personaId.trim()) clean.personaId = opts.personaId.trim();
      if (opts.sinceDays != null && VALID_SINCE_DAYS.has(Number(opts.sinceDays))) {
        clean.sinceDays = Number(opts.sinceDays);
      }
    }

    try {
      const { loadCompare } = require('./v2/read-models/compare-read-model');
      const { tryDb } = require('./v2/db/helpers/db-safe');
      const db = tryDb();
      const core = loadCompare(db, accountId, clean);
      return { ok: true, data: core };
    } catch (err) {
      return { ok: false, error: err.message, code: 'compare_load_error' };
    }
  });

  // ─── EXPORT_HISTORY — append-only export ledger reads (W3) ───────────────
  // recordExport is called server-side by W5 — no renderer write channel here.

  ipcMain.handle(CHANNELS.EXPORT_HISTORY.LIST, (event, opts) => {
    validateSender(event);
    let clean;
    try {
      clean = validateExportHistoryListOpts(opts);
    } catch (err) {
      return { error: err.message };
    }
    // Read through the read model so the renderer gets the canonical camelCase
    // shape ({ rangeLabel, filePath, createdAt }) — NOT the write-model's raw
    // snake_case rows (which silently rendered blank in the Recent-exports list).
    const { loadExportHistory } = require('./v2/read-models/export-history-read-model');
    // 2026-09-25 optimize-16 w2b2 (u28, DESIGN-1.6 §5.7 "Recent exports …
    // existence-checked, flagging every temporary-folder file"): each row says
    // whether its file is still there and whether it sits in a temporary
    // folder the system may clear. A stat only — nothing is opened or moved.
    return { exports: loadExportHistory(clean).exports.map(_withExportFileFacts) };
  });

  ipcMain.handle(CHANNELS.EXPORT_HISTORY.GET, (event, id) => {
    validateSender(event);
    let exportId;
    try {
      exportId = validateMilestoneId(id); // same opaque-id rules
    } catch (err) {
      return { error: 'Invalid export id' };
    }
    const { getExport } = require('./v2/write-models/export-history');
    const row = getExport(exportId);
    if (!row) return { error: 'Not found' };
    return { export: row };
  });

  // w2b2 (u28): existence and temporary-folder facts for a ledger row.
  function _withExportFileFacts(row) {
    if (!row || typeof row !== 'object') return row;
    const fp = typeof row.filePath === 'string' && row.filePath ? row.filePath : null;
    if (!fp) return { ...row, exists: null, temporary: false };
    let exists = null;
    try { exists = fs.existsSync(fp); } catch (_) { exists = null; }
    let temporary = false;
    try {
      const os = require('os');
      const roots = [os.tmpdir(), '/tmp', '/private/tmp', '/var/folders', '/private/var/folders'];
      temporary = roots.some((r) => r && (fp === r || fp.startsWith(r.endsWith(path.sep) ? r : r + path.sep)));
    } catch (_) { temporary = false; }
    return { ...row, exists, temporary };
  }

  // w2b2 (u28, §5.7 Share caption "Files go to Documents › Fanmetrics ›
  // Reports"): the save dialog opens there, created on first use. A folder
  // the owner set in Settings (`settings.reportsFolder`, when present) wins;
  // the dialog still lets them pick anywhere.
  function _reportsFolder() {
    try {
      const settings = require('./store').loadSettings() || {};
      const own = typeof settings.reportsFolder === 'string' && settings.reportsFolder ? settings.reportsFolder : null;
      const dir = own || path.join(app.getPath('documents'), 'Fanmetrics', 'Reports');
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    } catch (_) {
      return null;
    }
  }

  // ─── EXPORT — real file-generation for the Export screen (W5) ─────────────
  //
  // SAVE: validates payload, shows a native save dialog, generates the artifact
  // (pdf via offscreen BrowserWindow, web as .html, csv, excel as SpreadsheetML,
  // google-sheets as a delegate to the sheets sync), records the export, and
  // returns { success, filePath } | { success:false, reason:'canceled' } | { error }.
  //
  // COPY_LINK: same generation path but writes to clipboard and returns the
  // file:// path as the "share link" (no server exists so the local path is the
  // honest artifact).
  //
  // OPEN: resolves a recorded export-history id to its file_path and calls
  // shell.openPath() so Recent-exports re-open works.

  ipcMain.handle(CHANNELS.EXPORT.SAVE, async (event, accountId, payload) => {
    validateSender(event);
    const rsRefusal = _restoreRefusal();
    if (rsRefusal) return rsRefusal;
    // accountId is nullable (workspace-wide export); only validate when present.
    if (accountId != null) validateAccountId(accountId);
    let data;
    try {
      data = validateExportSavePayload(payload);
    } catch (err) {
      return { error: err.message };
    }

    // google-sheets: delegate to the existing sheets sync (no local file).
    if (data.format === 'google-sheets') {
      const settings = require('./store').loadSettings();
      const jsonPath = settings.sheetsServiceAccountJsonPath;
      const spreadsheetId = settings.sheetsSpreadsheetId;
      if (!jsonPath || !spreadsheetId) {
        return { error: 'Google Sheets is not configured. Set the service-account JSON path and spreadsheet ID in Settings.' };
      }
      try {
        const { runSheetsSync } = require('./sheets-sync');
        const { recordSheetsSync } = require('./sheets-sync-state');
        const results = await runSheetsSync({ accountId: accountId || null, serviceAccountJsonPath: jsonPath, spreadsheetId });
        recordSheetsSync({ accountId: accountId || null, results });
        // Record in export ledger (no local file for sheets sync).
        try {
          const { recordExport } = require('./v2/write-models/export-history');
          await withLock(LOCK_EXPORT_HISTORY, () =>
            recordExport({ accountId: accountId || null, kind: data.kind, format: data.format, rangeLabel: data.rangeLabel || null, filePath: null }));
        } catch (_) { /* non-fatal — ledger failure must not fail the export */ }
        return { success: true, filePath: null, sheetsSync: results };
      } catch (err) {
        return { error: err.message };
      }
    }

    // All local formats: show a native save dialog.
    const ext = data.format === 'pdf' ? 'pdf'
      : data.format === 'web' ? 'html'
      : data.format === 'csv' ? 'csv'
      : 'xlsx'; // excel (SpreadsheetML)

    const filters = data.format === 'pdf'   ? [{ name: 'PDF Documents', extensions: ['pdf'] }]
      : data.format === 'web'   ? [{ name: 'HTML Files', extensions: ['html'] }]
      : data.format === 'csv'   ? [{ name: 'CSV Files', extensions: ['csv'] }]
      : [{ name: 'Excel Workbooks', extensions: ['xlsx'] }];

    // Strip any extension the caller may have included in filename, then re-add
    // the canonical one so the dialog's defaultPath is always clean.
    const baseWithoutExt = data.filename.replace(/\.[a-zA-Z0-9]{1,5}$/, '');
    const folder = data.kind === 'report' ? _reportsFolder() : null;
    const defaultPath = folder ? path.join(folder, `${baseWithoutExt}.${ext}`) : `${baseWithoutExt}.${ext}`;

    const win = BrowserWindow.fromWebContents(event.sender);
    // w2b2 (u28, DESIGN-1.6 §5.7 "Share… (the macOS sheet, no default
    // recipient)"): a report PDF asked for with `share: true` is written
    // straight into the Reports folder (no save dialog, a new name when one
    // exists) and the system share menu opens on that file. Read from the raw
    // payload as a strict boolean; the validator's sanitized copy is unchanged.
    const share = !!(payload && payload.share === true) && data.kind === 'report' && data.format === 'pdf';
    let filePath;
    if (share) {
      if (!folder) return { error: 'The Reports folder could not be created.' };
      let candidate = path.join(folder, `${baseWithoutExt}.${ext}`);
      for (let n = 2; fs.existsSync(candidate) && n < 1000; n += 1) {
        candidate = path.join(folder, `${baseWithoutExt} ${n}.${ext}`);
      }
      filePath = candidate;
    } else {
      try {
        const result = await _showSaveDialogVisible(win, {
          title: data.kind === 'report' ? 'Save Report' : 'Save Spreadsheet',
          defaultPath,
          filters,
        });
        if (result.canceled || !result.filePath) return { success: false, reason: 'canceled' };
        filePath = result.filePath;
      } catch (err) {
        return { error: `Save dialog failed: ${err.message}` };
      }
    }

    // Generate the file content.
    try {
      if (data.format === 'pdf') {
        await _generatePdf(data.html, filePath, win);
      } else if (data.format === 'web') {
        fs.writeFileSync(filePath, data.html, 'utf8');
      } else if (data.format === 'csv') {
        // item 3: multi-sheet CSV — one file per sheet when >1 sheet selected.
        const csvSheets = (data.sheets || []).filter((s) => s && s.rows);
        if (csvSheets.length <= 1) {
          const sheet = csvSheets[0] || { rows: [] };
          const lines = sheet.rows.map((row) => row.map((cell) => csvCell(cell)).join(','));
          fs.writeFileSync(filePath, lines.join('\n'), 'utf8');
        } else {
          const baseNoExt = filePath.replace(/\.csv$/i, '');
          const writtenPaths = [];
          for (const sheet of csvSheets) {
            const safeName = (sheet.name || 'sheet').replace(/[^a-z0-9 _-]/gi, '_');
            const sheetPath = `${baseNoExt} - ${safeName}.csv`;
            const lines = sheet.rows.map((row) => row.map((cell) => csvCell(cell)).join(','));
            fs.writeFileSync(sheetPath, lines.join('\n'), 'utf8');
            writtenPaths.push(sheetPath);
          }
          filePath = writtenPaths[0]; // primary path for the ledger
        }
      } else if (data.format === 'excel') {
        const xlsxBuf = _buildSpreadsheetML(data.sheets);
        fs.writeFileSync(filePath, xlsxBuf);
      }
    } catch (err) {
      log.error('[export:save] generation failed:', err.message);
      return { error: `Export generation failed: ${err.message}` };
    }

    // Record in export ledger.
    try {
      const { recordExport } = require('./v2/write-models/export-history');
      await withLock(LOCK_EXPORT_HISTORY, () =>
        recordExport({ accountId: accountId || null, kind: data.kind, format: data.format, rangeLabel: data.rangeLabel || null, filePath }));
    } catch (_) { /* non-fatal */ }

    if (share) {
      return require('./shared/share-or-reveal').shareOrReveal(filePath, { electron: require('electron'), win });
    }
    return { success: true, filePath };
  });

  // 1.6 B5 — the built-in Help's "Save guide as PDF". Validate, ask through the
  // normal save sheet, render with the same offscreen printToPDF path as Reports.
  // Not recorded in the export ledger (the guide is not a report).
  // 1.6 B4: the Customizer's Text size. main owns the zoom (app-menu.js); these
  // two reach its controller. SET takes a number only and snaps it to the menu's
  // ladder (electron/app-menu.js snapZoom), so no value outside it can be stored.
  ipcMain.handle(CHANNELS.TEXT_SIZE.GET, async (event) => {
    validateSender(event);
    const ctl = require('./app-menu').currentAppMenu();
    if (!ctl || typeof ctl.readTextSize !== 'function') return { factor: 1, displayId: null };
    return ctl.readTextSize();
  });
  ipcMain.handle(CHANNELS.TEXT_SIZE.SET, async (event, payload) => {
    validateSender(event);
    const factor = payload && payload.factor;
    if (typeof factor !== 'number' || !Number.isFinite(factor)) return { success: false, error: 'factor must be a number' };
    const ctl = require('./app-menu').currentAppMenu();
    if (!ctl || typeof ctl.setTextSize !== 'function') return { success: false, error: 'text size is not available' };
    const next = await ctl.setTextSize(factor);
    return next === null ? { success: false, error: 'no window' } : { success: true, factor: next };
  });

  ipcMain.handle(CHANNELS.HELP.SAVE_GUIDE_PDF, async (event, payload) => {
    validateSender(event);
    let data;
    try {
      data = require('./help-guide-pdf').validateGuidePdfPayload(payload);
    } catch (err) {
      return { error: err.message };
    }
    const { GUIDE_FILE_BASENAME } = require('./help-guide-pdf');
    const win = BrowserWindow.fromWebContents(event.sender);
    let filePath;
    try {
      const result = await _showSaveDialogVisible(win, {
        title: 'Save guide as PDF',
        defaultPath: `${GUIDE_FILE_BASENAME}.pdf`,
        filters: [{ name: 'PDF Documents', extensions: ['pdf'] }],
      });
      if (result.canceled || !result.filePath) return { success: false, reason: 'canceled' };
      filePath = result.filePath;
    } catch (err) {
      return { error: `Save dialog failed: ${err.message}` };
    }
    try {
      await _generatePdf(data.html, filePath, win);
    } catch (err) {
      log.error('[help:save-guide-pdf] generation failed:', err.message);
      return { error: `Could not save the guide: ${err.message}` };
    }
    return { success: true, filePath };
  });

  ipcMain.handle(CHANNELS.EXPORT.COPY_LINK, async (event, accountId, payload) => {
    validateSender(event);
    const rsRefusal = _restoreRefusal();
    if (rsRefusal) return rsRefusal;
    if (accountId != null) validateAccountId(accountId);
    let data;
    try {
      data = validateExportSavePayload(payload);
    } catch (err) {
      return { error: err.message };
    }

    // google-sheets: no local file; clipboard gets the spreadsheet hint.
    if (data.format === 'google-sheets') {
      const { clipboard } = require('electron');
      clipboard.writeText('Google Sheets export — use the "Download" button to sync to Sheets.');
      return { success: true, value: 'google-sheets-sync' };
    }

    // Generate to a temp file, copy file:// URL to clipboard.
    const os = require('os');
    const ext = data.format === 'pdf' ? 'pdf'
      : data.format === 'web' ? 'html'
      : data.format === 'csv' ? 'csv'
      : 'xlsx';
    const baseWithoutExt = data.filename.replace(/\.[a-zA-Z0-9]{1,5}$/, '');
    const tmpPath = path.join(os.tmpdir(), `${baseWithoutExt}-${Date.now()}.${ext}`);

    const win = BrowserWindow.fromWebContents(event.sender);
    try {
      if (data.format === 'pdf') {
        await _generatePdf(data.html, tmpPath, win);
      } else if (data.format === 'web') {
        fs.writeFileSync(tmpPath, data.html, 'utf8');
      } else if (data.format === 'csv') {
        // item 3: multi-sheet CSV in copy-link path — write first sheet to tmp.
        // (Copy-link is a single path; just use the first sheet for the clipboard.)
        const sheet = (data.sheets || [])[0] || { rows: [] };
        const lines = sheet.rows.map((row) => row.map((cell) => csvCell(cell)).join(','));
        fs.writeFileSync(tmpPath, lines.join('\n'), 'utf8');
      } else if (data.format === 'excel') {
        const xlsxBuf = _buildSpreadsheetML(data.sheets);
        fs.writeFileSync(tmpPath, xlsxBuf);
      }
    } catch (err) {
      log.error('[export:copy-link] generation failed:', err.message);
      return { error: `Export generation failed: ${err.message}` };
    }

    const fileUrl = `file://${tmpPath.replace(/\\/g, '/')}`;
    // FIX 4: clipboard failure must be honest — do NOT return { success:true }
    // claiming the link was copied when writeText() threw. Return success:true
    // with copied:false so the renderer can show an honest notice (the file path
    // is still returned in `value` so the user can locate the artifact).
    let clipboardCopied = false;
    let clipboardError = null;
    try {
      const { clipboard } = require('electron');
      clipboard.writeText(fileUrl);
      clipboardCopied = true;
    } catch (clipErr) {
      log.warn('[export:copy-link] clipboard write failed:', clipErr.message);
      clipboardError = clipErr.message || 'Could not copy to clipboard';
    }

    // Record in ledger (tmp path so Recent-exports can re-open it).
    try {
      const { recordExport } = require('./v2/write-models/export-history');
      await withLock(LOCK_EXPORT_HISTORY, () =>
        recordExport({ accountId: accountId || null, kind: data.kind, format: data.format, rangeLabel: data.rangeLabel || null, filePath: tmpPath }));
    } catch (_) { /* non-fatal */ }

    return { success: true, value: fileUrl, copied: clipboardCopied, ...(clipboardError ? { clipboardError } : {}) };
  });

  ipcMain.handle(CHANNELS.EXPORT.OPEN, async (event, id) => {
    validateSender(event);
    const rsRefusal = _restoreRefusal();
    if (rsRefusal) return rsRefusal;
    // id is an export-history UUID; the renderer only ever sends ledger ids
    // (report-adapter openExport). fix16 ipc-guard (ipc-surface-r1-4): the old
    // raw-path fallback let any file under Downloads/Desktop/tmp (an .app, a
    // .command, a symlink to anywhere) reach shell.openPath. Gone: no ledger
    // row → refused, and even a ledger row opens only an export file type.
    let filePath = null;
    if (typeof id === 'string' && id.length > 0 && id.length <= 200) {
      try {
        const cleanId = validateMilestoneId(id);
        const { getExport } = require('./v2/write-models/export-history');
        const row = getExport(cleanId);
        if (row && row.file_path) filePath = row.file_path;
      } catch (_) { /* not a valid opaque id */ }
    }
    if (!filePath) return { error: 'Invalid export id' };
    if (!fs.existsSync(filePath)) return { error: 'File not found on disk' };
    let realPath;
    try { realPath = fs.realpathSync(filePath); } catch (_) { return { error: 'File not found on disk' }; }
    const ext = path.extname(realPath).toLowerCase();
    if (!OPENABLE_EXPORT_EXTS.includes(ext) || path.extname(filePath).toLowerCase() !== ext) {
      return { error: 'That file type is not an export' };
    }
    try {
      const errMsg = await shell.openPath(filePath);
      if (errMsg) return { error: errMsg };
      return { success: true };
    } catch (err) {
      return { error: err.message };
    }
  });

  // ─── INTEGRATIONS — keyless ICS / Odesli / MusicBrainz (§2) ───────────────

  // ICAL handler removed 2026-08-31 (IPC reaping) — channel had zero renderer callers.

  // ODESLI_ENRICH handler removed 2026-08-31 (IPC reaping) — channel had zero renderer callers.

  // MB_ENRICH handler removed 2026-08-31 (IPC reaping) — channel had zero renderer callers.

  ipcMain.handle(CHANNELS.ANALYTICS.LIST_ROUNDED, async (event, accountId) => {
    validateSender(event);
    if (accountId != null) validateAccountId(accountId);
    // Server-side gate: honour the toggle as documented — if the feature is off,
    // return an empty queue regardless of on-disk data. This prevents a direct
    // IPC call from bypassing the renderer-side toggle enforcement.
    if (store.loadSettings().scrapingFlagRounded !== true) return { items: [] };
    try {
      const { accounts } = store.loadAccounts();
      const settings = store.loadSettings();
      const roundedConfirmed = (settings.roundedConfirmed && typeof settings.roundedConfirmed === 'object')
        ? settings.roundedConfirmed
        : {};
      const { dataDir, _localDateKey } = require('./store/shared/paths');
      const targetAccounts = accountId
        ? accounts.filter((a) => a.id === accountId)
        : accounts;
      const items = [];
      for (const account of targetAccounts) {
        const platformKeys = Object.keys(account.platforms || {}).filter(
          (k) => account.platforms[k] && account.platforms[k].enabled
        );
        for (const platformKey of platformKeys) {
          // Read the latest snapshot for this platform (today's file if it exists,
          // otherwise scan the directory for the most recent one).
          const dir = require('path').join(dataDir, account.id);
          if (!require('fs').existsSync(dir)) continue;
          const files = require('fs').readdirSync(dir)
            .filter((f) => f.startsWith(platformKey + '-') && f.endsWith('.json') && !f.endsWith('-history.json'))
            .sort()
            .reverse();
          if (!files.length) continue;
          let snapshot = null;
          try {
            snapshot = JSON.parse(require('fs').readFileSync(require('path').join(dir, files[0]), 'utf8'));
          } catch (_) { continue; }
          const src = snapshot && snapshot.followers_source;
          if (src !== 'rounded' && src !== 'og_likes') continue;
          const confirmedKey = `${account.id}_${platformKey}`;
          if (roundedConfirmed[confirmedKey] === true) continue;
          items.push({
            accountId: account.id,
            accountName: account.name || account.id,
            platform: platformKey,
            followers: snapshot.followers || null,
            followers_source: src,
            scraped_at: snapshot.scraped_at || null,
          });
        }
      }
      return { items };
    } catch (err) {
      log.error('analytics:list-rounded error:', err.message);
      return { items: [], error: err.message };
    }
  });

  ipcMain.handle(CHANNELS.ANALYTICS.CONFIRM_ROUNDED, async (event, payload) => {
    validateSender(event);
    const rsRefusal = _restoreRefusal();
    if (rsRefusal) return rsRefusal;
    if (!payload || typeof payload !== 'object') return { ok: false, error: 'Invalid payload' };
    const { accountId, platform } = payload;
    try {
      validateAccountId(accountId);
      validatePlatform(platform);
      // Narrow read: only pull the roundedConfirmed map so we can merge the new
      // key in. The write uses savePartialSettings (locked, atomic, shallow-merge)
      // so concurrent writes to OTHER settings keys (e.g. scrapingFlagRounded) are
      // not lost — this eliminates the stale-clobber race of the prior full-object
      // saveSettings({ ...settings, ... }) pattern.
      const { roundedConfirmed: existingMap } = store.loadSettings();
      const existing = (existingMap && typeof existingMap === 'object') ? existingMap : {};
      const key = `${accountId}_${platform}`;
      const updated = { ...existing, [key]: true };
      await store.savePartialSettings({ roundedConfirmed: updated });
      return { ok: true };
    } catch (err) {
      log.error('analytics:confirm-rounded error:', err.message);
      return { ok: false, error: err.message };
    }
  });
}

// ---------------------------------------------------------------------------
// CREATIVE — local-lab creative analysis handlers. Lazy-require the service
// so it doesn't load before bootstrapDb() sets up the SQLite singleton.
// ---------------------------------------------------------------------------

function _validateCreativeRef(ref) {
  if (!ref || typeof ref !== 'object') throw new Error('Invalid creative ref');
  if (ref.postId != null) {
    if (!Number.isInteger(ref.postId) || ref.postId <= 0) {
      throw new Error('postId must be a positive integer');
    }
    return { postId: ref.postId };
  }
  if (typeof ref.canonicalKey === 'string' && ref.canonicalKey.length > 0) {
    if (ref.canonicalKey.length > 500) throw new Error('canonicalKey too long');
    return { canonicalKey: ref.canonicalKey };
  }
  if (ref.accountId && ref.platformKey && ref.externalPostId) {
    validateAccountId(ref.accountId);
    validatePlatform(ref.platformKey);
    if (typeof ref.externalPostId !== 'string' || ref.externalPostId.length === 0) {
      throw new Error('externalPostId must be a non-empty string');
    }
    if (ref.externalPostId.length > 500) throw new Error('externalPostId too long');
    return {
      accountId: ref.accountId,
      platformKey: ref.platformKey,
      externalPostId: ref.externalPostId,
    };
  }
  throw new Error('Invalid creative ref: need postId, canonicalKey, or accountId+platformKey+externalPostId');
}

function _validateJobId(id) {
  if (typeof id !== 'string' || id.length === 0 || id.length > 100) {
    throw new Error('Invalid jobId');
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('Invalid jobId chars');
  return id;
}

function _validateCreativeOverrides(overrides) {
  if (!overrides || typeof overrides !== 'object') return {};
  const out = {};
  if (overrides.force != null) out.force = overrides.force === true;
  // Test/dev escape hatch for fast validation. Do not allow renderer-provided
  // model paths, Python paths, lab paths, or model ids; the lab is packaged.
  if (overrides.provider != null) {
    if (overrides.provider !== 'mock' && overrides.provider !== 'ollama') {
      throw new Error('Invalid creative provider');
    }
    out.provider = overrides.provider;
  }
  return out;
}

function _registerCreativeHandlers() {
  ipcMain.handle(CHANNELS.CREATIVE.POST_GET, (event, args) => {
    validateSender(event);
    if (!args || !Number.isInteger(args.postId) || args.postId <= 0) {
      throw new Error('postId must be a positive integer');
    }
    const service = require('./creative-analysis').service;
    return service.getCreativeStateForPost(args.postId);
  });

  ipcMain.handle(CHANNELS.CREATIVE.POST_ENQUEUE, (event, args) => {
    validateSender(event);
    const ref = _validateCreativeRef(args && args.ref);
    const overrides = _validateCreativeOverrides(args && args.overrides);
    const service = require('./creative-analysis').service;
    try {
      return service.enqueuePostAnalysis(ref, overrides);
    } catch (err) {
      log.warn('[creative] enqueue failed:', err && err.message);
      return { error: (err && err.message) || 'enqueue failed' };
    }
  });

  ipcMain.handle(CHANNELS.CREATIVE.JOB_CANCEL, (event, args) => {
    validateSender(event);
    const jobId = _validateJobId(args && args.jobId);
    const service = require('./creative-analysis').service;
    return service.cancelJob(jobId);
  });

  // JOBS_LIST handler removed 2026-08-31 (IPC reaping) — channel had zero renderer callers.

  // Embedded creative-analysis model (Gemma 4 E4B GGUF + mmproj). The installer
  // owns its own broadcaster — we wire it once here so renderer subscribers get
  // every state change.
  let modelInstall;
  try {
    modelInstall = require('./creative-analysis').modelInstall;
  } catch (err) {
    log.error('[creative-model] failed to load module:', err && err.message, err && err.stack);
    return;
  }
  modelInstall.setBroadcaster((status) => {
    try {
      const { BrowserWindow } = require('electron');
      const wins = BrowserWindow.getAllWindows ? BrowserWindow.getAllWindows() : [];
      for (const w of wins) {
        if (!w.isDestroyed()) w.webContents.send(CHANNELS.CREATIVE.MODEL_PROGRESS, status);
      }
    } catch (_) { /* test ctx */ }
  });

  ipcMain.handle(CHANNELS.CREATIVE.MODEL_STATUS, (event) => {
    validateSender(event);
    return modelInstall.getStatus();
  });

  ipcMain.handle(CHANNELS.CREATIVE.MODEL_INSTALL, async (event) => {
    validateSender(event);
    try {
      return await modelInstall.install();
    } catch (err) {
      log.warn('[creative-model] install failed:', err && err.message);
      return { ok: false, error: (err && err.message) || 'install failed' };
    }
  });

  ipcMain.handle(CHANNELS.CREATIVE.MODEL_CANCEL, (event) => {
    validateSender(event);
    return modelInstall.cancel();
  });

  ipcMain.handle(CHANNELS.CREATIVE.MODEL_UNINSTALL, async (event) => {
    validateSender(event);
    try {
      return await modelInstall.uninstall();
    } catch (err) {
      log.warn('[creative-model] uninstall failed:', err && err.message);
      return { ok: false, error: (err && err.message) || 'uninstall failed' };
    }
  });
}

module.exports = {
  getAppPresence,
  // fix16 w-ipc: writer-change hooks, sync recovery channels, restore gate and
  // the ordered artist-pair quiesce (tests/fix16-wire-ipc-*.test.js).
  _editionBeforeWriterChange,
  _editionAfterWriterChange,
  _withWriterChangeHooks,
  _validateResetPartitionPayload,
  _syncRecoveryCall,
  _restoreRefusal,
  RESTORE_GATED_CHANNELS,
  setDbBootFailure,
  _dbReadOnlyRefusal,
  _withConfirmedRole,
  _editionRecoveryBusy,
  _quiesceAccountsInOrder,
  _undoArtistToolQuiesced,
  _setEditionHostForTests: (h) => { _editionHost = h || null; },
  // 1.6 B5 Tools reader guard (pure; takes the edition host for tests).
  _ownerToolReaderRefusal,
  _captureOpenReaderAllowed,
  _captureImportUnderLease,
  _serviceLeaseRequiredFor,
  _pitchWriteLeased,
  _leaseRunResult,
  _ownerToolUnderLease,
  _ownerToolUnderLeases,
  _bundleDeps,
  _pendingReorganisationRefusal,
  _readerRefusalFor,
  TRAVEL_WRITE_CHANNELS,
  _generatePdf,
  _withPdfCsp,
  PDF_PAGE_CSP,
  _editionReaderSignals,
  _onTeamStatusForRole,
  _rememberConfirmedRole,
  _collectorManualRefusal,
  _collectorModeRoleRefusal,
  _noteMembershipRoles,
  _resetMembershipRolesForTests: () => { _membershipRoles = null; },
  _onSettingsPatchForRole,
  registerIpcHandlers,
  _registerV2Handlers,
  // optimize-16 w1c unit 1.9 — the read-only wave-1 channels and their test seams.
  _registerWave1ReadHandlers,
  // 1.9 F cross-data — the first-row read-model channels.
  _registerCrossDataReadHandlers,
  _setWave1ReadSeamsForTests,
  _coverWellsFromPixels,
  _decodePngRgba,
  _onNativeThemeUpdated,
  WAVE1_LIMITS,
  _registerCreativeHandlers,
  _registerIdentityHandlers,
  _isAllowedExternalUrl,
  _isAllowedMailtoUrl,
  _redactSettingsForRenderer: redactSettingsForRenderer,
  sweepCoverCache,
  // U1 test seams. Exported so a test can prove the R7 single-writer property
  // (one cloud session shared by the controller and the token supplier) and the
  // R6 repoint without booting an Electron runtime.
  _getSharedCloudSession,
  _syncTokenSupplier,
  _resolveSyncIdentity,
  // SD-60 — the auto-scrape scheduler's evidence-writer gate. main.js calls it
  // on every scheduled tick that would otherwise fire; nothing else may.
  _scheduledCaptureWriterGate,
  _getIdentityOrchestrator,
  _resetIdentityOrchestratorForTests,
  // FU-SY-8 test seams — the cloud team lifecycle. Exported for the same reason
  // the identity seams are: a test must be able to prove the master-switch
  // refusal, the shared-session reuse and the role vocabulary without booting an
  // Electron runtime.
  _registerTeamCloudHandlers,
  _getTeamOrchestrator,
  _resetTeamOrchestratorForTests,
  TEAM_INVITABLE_ROLES,
  // FU-SY-6 master switch. Exported so the off-state tests can assert the ONE
  // reader, the ONE typed refusal and the two envelope shapes rather than
  // re-deriving them, and so a verifier can find every gate from one symbol.
  INAPP_SYNC_SETTING_KEY,
  INAPP_SYNC_DISABLED_CODE,
  INAPP_SYNC_DISABLED_MESSAGE,
  // The 1.0.2 ABSENT-key default (owner ruling, FU-SY-9 step 6, 2026-08-10).
  // Exported so a test pins the SHIPPED value instead of restating it — a
  // hand-written `assert.equal(true, true)` would survive the constant being
  // flipped back, which is exactly the regression worth catching.
  INAPP_SYNC_DEFAULT_ENABLED,
  _inappSyncEnabled,
  // The pure predicate, exported so the after-scrape seam's shared use of it
  // can be asserted directly rather than inferred from the seam's behaviour.
  _inappSyncEnabledFrom,
  _inappSyncDisabledStatus,
  _getSyncDriver,
  // Read-only seam. `identity:migrate` spends this record to delete the legacy
  // pairing secret, so a test has to be able to prove a disabled run leaves NO
  // spendable proof behind — not merely that the migrate channel is refused.
  _lastSyncOutcomeForTests: () => _lastSyncOutcome,
  // U2 (internal-alpha campaign §4-U2) — after-scrape sync cadence. Exported
  // so main.js's scheduled daily-sweep completion can call the SAME trigger the
  // in-file SCRAPE.RUN_ALL and SCRAPE.REFRESH handlers use — all three scrape
  // completion seams share one process-wide coalescing state — and so a test
  // can drive the cadence without a live Electron runtime.
  _triggerSyncAfterScrapeCompletion,
  // 1.7 edition sync lifecycle seams (main.js boot + before-quit; tests).
  reconcileEditionSync,
  stopEditionSync,
  _notifyEditionDataChanged,
  _performSyncRunOnce,
  // The ONE in-flight gate every sync caller shares (luna r1 F1). Exported as
  // a TEST SEAM so a test can prove the wiring — that the `v2:sync:runOnce`
  // handler and the after-scrape cadence really do share one gate — and read
  // its `stats()` to tell an attempt that RAN from one that was coalesced or
  // joined. Nothing in the app reads it from here.
  _syncRunGate,
};
