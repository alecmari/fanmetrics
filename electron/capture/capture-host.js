'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// capture-host — owns the in-app Capture Window (release 3.6).
//
// One BaseWindow per session holding two side-by-side WebContentsViews:
//   • pageView  — the platform's own dashboard, loaded in the SHARED
//     session.fromPartition('persist:capture') so logins persist between runs
//     and across platforms. NO preload, NO injection — we never put our UI
//     inside the platform page (CSP risk); observation is via CDP only.
//   • panelView — our companion panel (renderer/social/capture-panel/), a
//     340px rail showing the checklist, % progress, current instruction,
//     capture counts, credential assist, and the Finish & Import button.
//
// Collection model:
//   streaming  → cdp-observer (PASSIVE network reads, Network domain only)
//   pitching   → a read-only DOM poll (shaper.domScript via executeJavaScript;
//                no clicks, no fetches — Daily Playlists expansion is a USER
//                gesture the panel instructs)
//
// Import lands through electron/sync-import (the same ingest as the extension)
// inside withLock(LOCK_RELEASES(accountId)) — payloads carry
// source_origin='passive'.
//
// Credentials: electron/capture/credential-helper.js + secret-store
// (capture:<platform>). While the user sits on a login URL we snapshot the
// typed values (read-only); when they navigate away the panel offers
// "Remember email & password for this Mac?". Autofill never auto-submits.
// Passwords never cross into any renderer and are never logged.
// ─────────────────────────────────────────────────────────────────────────────

const path = require('path');
const crypto = require('crypto');
const fs = require('fs'); // TEMP: discovery screenshot button (CAPTURE_DIAG only)
const electron = require('electron');
const { BaseWindow, WebContentsView, BrowserWindow, ipcMain, session, app, shell } = electron;
const log = require('electron-log');

// TEMP discovery flag — gates the matched-URL log + the panel "Save view" button.
const CAPTURE_DIAG = !!(process.env.CAPTURE_DIAG || process.env.APPLE_CAPTURE_DIAG);

const { CHANNELS } = require('../ipc-contract');
const { CaptureRun } = require('./capture-session');
const { getShaper } = require('./shapers');
const { PLATFORMS, isCapturePlatform } = require('./contract');
const { createCdpObserver } = require('./cdp-observer');
const credHelper = require('./credential-helper');
const { captureUserAgent } = require('./capture-ua');
const driftSentinel = require('./drift-sentinel');
// PLAN-TEAM-SYNC U7: the team capture lock (flag default OFF; see team-capture.js).
const teamCapture = require('./team-capture');
// 1.9 C7: an unsaved run is held in a local file until it is saved or discarded.
const heldRun = require('./held-run');

// A348: the capture-panel mockup's rail has a 372px minimum. At 340 the guide
// rows wrapped. Window geometry only — nothing about capture changes.
const PANEL_WIDTH = 372;
const WINDOW_WIDTH = 1280 + PANEL_WIDTH;
const WINDOW_HEIGHT = 880;
const PARTITION_SHARED = 'persist:capture';
const DOM_POLL_MS = 3000;
const LOGIN_SNAPSHOT_MS = 1500;

// Login is sometimes inside a cross-origin auth iframe (Apple ID on
// idmsa.apple.com / appleid.apple.com). executeJavaScript runs in the MAIN
// frame only, so snapshot/autofill must also reach these allowlisted auth
// frames. Read-only snapshot; fill-only autofill — never submits.
const AUTH_FRAME_HOSTS = /(^|\.)idmsa\.apple\.com$|(^|\.)appleid\.apple\.com$/i;
function _isAuthFrameHost(url) { try { return AUTH_FRAME_HOSTS.test(new URL(url).host); } catch (_) { return false; } }

/** The page view's live main-frame URL ('' when unreadable). */
function _mainFrameUrl(wc) {
  try { return String((wc && wc.getURL && wc.getURL()) || ''); } catch (_) { return ''; }
}

/**
 * Run a credential script (snapshot or fill) in the main frame + allowlisted
 * auth sub-frames — but ONLY when the main frame is on the platform's own
 * hosts (credHelper.isPlatformCredentialHost). Off-platform pages get nothing:
 * no snapshot of typed values, no fill of the saved password. Sub-frames must
 * be both an allowlisted auth host and on the platform's domains.
 * Uses Electron webFrameMain `wc.mainFrame.framesInSubtree` (Electron 41).
 * Wrapped in try/catch so a missing API degrades to main-frame-only behavior
 * (no regression for platforms without auth iframes).
 *
 * @param {import('electron').WebContents} wc
 * @param {string} script
 * @param {string} platform  capture platform key
 * @returns {Promise<Array>} results from all reached frames ([] off-platform)
 */
async function _execAcrossAuthFrames(wc, script, platform) {
  const results = [];
  if (!credHelper.isPlatformCredentialHost(platform, _mainFrameUrl(wc))) return results;
  try { results.push(await wc.executeJavaScript(script, false)); } catch (_) {}
  try {
    const main = wc.mainFrame;
    const frames = (main && main.framesInSubtree) ? main.framesInSubtree : [];
    for (const f of frames) {
      if (f === main) continue;
      if (!_isAuthFrameHost(f.url) || !credHelper.isPlatformCredentialHost(platform, f.url)) continue;
      try { results.push(await f.executeJavaScript(script, false)); } catch (_) {}
    }
  } catch (_) {}
  return results;
}

// ── Session scope / partition resolution ─────────────────────────────────────

/**
 * Sanitize an accountId for use in a Chromium partition name. Partition names
 * ride in the Chromium session-service key space — only allow characters that
 * are safe on all file systems AND cannot introduce shell-injection vectors
 * inside an Electron partition string. UUID format is already safe; this strips
 * anything outside [a-z0-9-] as defence-in-depth.
 * @param {string} accountId
 * @returns {string}
 */
function _sanitizePartitionSegment(accountId) {
  return String(accountId || '').toLowerCase().replace(/[^a-z0-9-]/g, '');
}

/**
 * Resolve the Chromium persistent-session partition for a given (accountId,
 * platform) pair, reading the caller-supplied scope or falling back to the
 * on-disk setting.
 *
 * @param {string} accountId
 * @param {string} platform  lowercased capture platform key
 * @param {'shared'|'artist'|null|undefined} [overrideScope]  caller-supplied
 *   scope (skips the settings lookup). Used in tests and when the IPC handler
 *   already fetched the settings.
 * @returns {string}  the Chromium partition string
 */
function resolvePartition(accountId, platform, overrideScope) {
  let scope = overrideScope;
  if (!scope) {
    try {
      const { loadSettings } = require('../store/settings-store');
      const settings = loadSettings();
      const key = `${String(accountId)}:${String(platform)}`;
      scope = (settings.captureSessionScopes && settings.captureSessionScopes[key]) || 'shared';
    } catch (_) {
      scope = 'shared';
    }
  }
  if (scope === 'artist') {
    const safe = _sanitizePartitionSegment(accountId);
    if (!safe) return PARTITION_SHARED;
    return `${PARTITION_SHARED}:${safe}`;
  }
  return PARTITION_SHARED;
}

function _resolveTargetArtist(accountId) {
  try {
    const { getDbSafe } = require('../v2/db/helpers/db-safe');
    const { accountReferenceNames } = require('../shared/artist-match');
    const db = getDbSafe();
    if (!db) return { displayName: null, refNames: [] };
    const refNames = accountReferenceNames(db, accountId);
    let displayName = null;
    try {
      const acc = db.prepare('SELECT name FROM accounts WHERE id = ?').get(accountId);
      if (acc && acc.name) displayName = acc.name;
    } catch (_) {}
    if (!displayName && refNames.length) displayName = refNames[0];
    return { displayName, refNames };
  } catch (_) { return { displayName: null, refNames: [] }; }
}

// Panel-internal message channels (panel ⇄ main). These are NOT part of the
// renderer IPC contract: the panel is a main-process-owned WebContentsView,
// messages flow over ipcMain.on (fire-and-forget; state comes back as status
// pushes). Keep out of window.api.
const PANEL = Object.freeze({
  READY:         'capture-panel:ready',
  IMPORT:        'capture-panel:import',
  AUTOFILL:      'capture-panel:autofill',
  // Artist-scope session with an empty per-artist slot: fill (never save) the
  // SHARED slot's login. Nothing is copied between slots.
  AUTOFILL_SHARED: 'capture-panel:autofill-shared',
  CREDS_SAVE:    'capture-panel:creds-save',
  // "Save sign-in for autofill" / "Save again": saves the typed login into THIS
  // session's slot now if both fields were captured, else arms the save offer.
  CREDS_ARM:     'capture-panel:creds-arm',
  CREDS_DISMISS: 'capture-panel:creds-dismiss',
  CREDS_FORGET:  'capture-panel:creds-forget',
  CLOSE:         'capture-panel:close',
  RESUME:        'capture-panel:resume',
  STATUS:        'capture-panel:status', // main → panel push
  THEME:         'capture-panel:theme',  // main → panel push (resolved theme tokens)
  SCREENSHOT:    'capture-panel:screenshot', // TEMP diagnostic (CAPTURE_DIAG only)
});

// U7: the countdown overlay's channels (overlay ⇄ main). Same model as PANEL:
// main-process-owned view, ipcMain.on, sender-checked against the live overlay.
// Mirrored in overlay-preload.js.
const OVERLAY = Object.freeze({
  READY:  'capture-overlay:ready',
  SUBMIT: 'capture-overlay:submit',
  KEEP:   'capture-overlay:keep',
  STATE:  'capture-overlay:state', // main → overlay push
});

// ── Singleton session state ───────────────────────────────────────────────────

/** @type {null | {
 *   win: import('electron').BaseWindow,
 *   pageView: import('electron').WebContentsView,
 *   panelView: import('electron').WebContentsView,
 *   run: CaptureRun,
 *   observer: { detach: Function } | null,
 *   domTimer: NodeJS.Timeout | null,
 *   credTimer: NodeJS.Timeout | null,
 *   pendingCreds: { username: string, password: string } | null,
 *   credsOffered: boolean,
 *   onLoginPage: boolean,
 *   currentUrl: string,
 *   loginFieldPresent: boolean,
 *   credStableTicks: number,
 *   credsDismissed: boolean,
 *   importing: boolean,
 *   themeVars: Record<string, string> | null,
 *   paused: boolean,
 *   targetArtist: string | null,
 *   targetRefNames: string[],
 *   pauseReason: 'confirm' | 'mismatch' | null,
 *   mismatchArtist: string | null,
 * }} */
let current = null;
let panelIpcRegistered = false;

// ── 1.9 C7: the held run ─────────────────────────────────────────────────────
//
// While a window's run changes it is held at most once every 2000 ms, and once
// more when the window closes, in <userData>/capture-held/ (held-run.js). The
// file is removed after a save from the window has committed, after a save
// from the file has committed, on discard, and on a wrong-artist pause (no
// file is written while that pause stands). A run that has captured nothing
// is never held. Nothing here adds a request or loads a page.

const HELD_THROTTLE_MS = 2000;
let heldClock = null; // tests: () => ms
function _heldNow() { return heldClock ? heldClock() : Date.now(); }
const heldTimers = {
  setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (t && typeof t.unref === 'function') t.unref(); return t; },
  clearTimeout: (t) => clearTimeout(t),
};
// `${accountId}--${platform}` of every save from a held file in flight.
const heldSaving = new Set();
// R75: window saves in flight per artist and site (`${accountId}--${platform}`
// -> count). Counted in importCurrentRun around the whole save, publish
// included, and kept when the window closes before the save ends.
const windowSaving = new Map();

const HELD_WORDS = Object.freeze({
  E_HELD_EXISTS: 'This artist and site have a run that was not saved. Resume it, save it or discard it before you start a new one.',
  E_HELD_OTHER_DAY: 'This run started on another day, so it cannot be resumed. Save it or discard it; start a new one for today.',
  E_HELD_NOT_COMPLETE: 'This run is missing parts that Save needs, so it cannot be saved as it is. Resume it today to finish it, or discard it.',
  E_HELD_NOT_COMPLETE_OTHER_DAY: 'This run is missing parts that Save needs, and it started on another day, so it can only be discarded.',
  E_HELD_BUSY: 'This run is being saved, or it is open in the capture window. Try again in a moment.',
  E_HELD_NONE: 'There is no unsaved run for this artist and site.',
  E_HELD_MISMATCH: 'This unsaved run does not belong to this artist and site, so it was set aside and not saved.',
  // R70: a run whose times are out of range for this Mac's clock.
  E_HELD_BAD_TIME: 'This run\u2019s times are out of range for this Mac\u2019s clock, so it cannot be saved or resumed. Check the date and time, or discard it.',
  // R71: a held file that is there but cannot be read right now (code E_HELD_BUSY).
  UNAVAILABLE: 'The unsaved run for this artist and site can\u2019t be read right now. Try again in a moment, or discard it.',
  // R72: a held file that could not be loaded was set aside (code E_HELD_MISMATCH).
  SET_ASIDE: 'This unsaved run could not be read, so it was set aside and nothing was saved or opened. You can start a new run.',
  // R75: a clean local ledger row matches this run on a service that needs
  // the team lease; only a save (inside the lease, after the catch-up) can tell.
  E_HELD_MAYBE_SAVED: 'This run looks saved already. Choose Save to check with the team, or discard it.',
  // R78: something outside the file (the database, the lease) failed; the
  // file is kept (code E_HELD_SAVE_FAILED).
  E_HELD_SAVE_FAILED: 'This run couldn\u2019t be saved right now. Nothing was saved. Try again.',
  // R80/R85: on a site whose ledger row lives outside the team partition
  // that holds its data (the pitch portals), a local "already saved" is never
  // proof: the file is kept (code E_HELD_CANT_CONFIRM). The list reason, the
  // resume refusal and the held-save refusal say the same: these words where
  // the team lease is needed, CANT_CONFIRM_NO_LEASE where it is not.
  E_HELD_CANT_CONFIRM: 'This computer can\u2019t confirm the team has this run. If its numbers already show in the app, discard it. If they don\u2019t, capture the site again after something on it has changed.',
  CANT_CONFIRM_NO_LEASE: 'This run may already be saved. If its numbers already show in the app, discard it. If they don\u2019t, capture the site again after something on it has changed.',
  // R95: on those same sites, a ledger row of this run with file_hash NULL
  // means it was saved with errors (some rows were written, some were not).
  // Saving its held file again there would record the same status changes
  // twice, so it is never saved again from the file: the file is kept, resume
  // and Save as is are refused, discard works (code E_HELD_SAVED_WITH_ERRORS).
  E_HELD_SAVED_WITH_ERRORS: 'This run was saved, but some of it could not be written. If its numbers show in the app, discard it. If they don\u2019t, capture the site again.',
  // R95c: a held save that committed with errors (ok: true, savedWithErrors:
  // true); never the import's errors, never counts. The file is kept.
  SAVED_WITH_ERRORS: 'Saved, but some of it could not be written.',
  // R83: a discard that threw (code E_HELD_BUSY); never the exception's text.
  DISCARD_FAILED: 'This unsaved run couldn\u2019t be discarded right now. Try again in a moment.',
});

function _heldRefusal(code, held, error) {
  const words = error || HELD_WORDS[code] || HELD_WORDS.E_HELD_NONE;
  return { ok: false, code, error: words, ...(held ? { held } : {}) };
}

function _heldDir() {
  const ud = _userDataDirSafe();
  return ud ? path.join(ud, heldRun.HELD_DIR_NAME) : null;
}

const _heldKey = (accountId, platform) => `${accountId}--${platform}`;

/**
 * R69: the database says whether a held run was already saved: a clean
 * ledger row for this artist and site whose quality.startedAt is the run's.
 * 'yes' | 'no' | 'unknown' (the check itself failed; R78).
 */
function _heldSavedState(h) {
  try {
    const { isRunSaved } = require('../v2/read-models/run-quality-read-model');
    const v = isRunSaved(h.accountId, h.platform, h.startedAt);
    return v === true ? 'yes' : (v === false ? 'no' : 'unknown');
  } catch (_) { return 'unknown'; }
}

/**
 * R95: the database says whether a held run was saved with errors: a ledger
 * row for this artist and site with file_hash NULL (a commit that reported
 * errors) whose quality.startedAt is the run's. Read-only. 'yes' | 'no' |
 * 'unknown' (the check itself failed).
 */
function _heldPartialState(h) {
  try {
    const { isRunSavedWithErrors } = require('../v2/read-models/run-quality-read-model');
    const v = isRunSavedWithErrors(h.accountId, h.platform, h.startedAt);
    return v === true ? 'yes' : (v === false ? 'no' : 'unknown');
  } catch (_) { return 'unknown'; }
}

/** R75: true when a save of this site needs the team lease on this Mac. */
function _leaseRequiredFor(platform) {
  try {
    const service = teamCapture.leaseServiceFor(platform) || platform;
    return require('../team/service-lease-run').leaseRequiredFor(service) === true;
  } catch (_) { return false; }
}

/**
 * R80: true when this site's import ledger row lives outside the partition
 * its lease guards. sync-import writes the ledger row with
 * stream_imports.service = the site's key; the team-sync registry places a
 * row in a service partition by that column (edition-tables serviceOf); the
 * lease is the one leaseServiceFor names. When the two differ (today the
 * three pitch portals: lease 'pitches', ledger row in no service partition),
 * the lease's rollback and catch-up never touch that row, so neither the row
 * nor the import's content-hash hit proves the team has the run. When the
 * answer cannot be worked out, true: the safe side (the file is kept and the
 * extra rollback scope only restores rows of this artist and site).
 */
function _ledgerOutsideLease(platform) {
  try {
    const lease = teamCapture.leaseServiceFor(platform);
    if (!lease) return false;
    const reg = require('../v2/sync/edition-tables');
    return reg.serviceOf('stream_imports', { [reg.SERVICE_TABLES.stream_imports]: platform }) !== lease;
  } catch (_) { return true; }
}

/**
 * R80: the extra rollback scopes of a leased save of this site: for a site
 * whose ledger row lives outside the leased partition, that artist's rows of
 * the site's key in stream_imports (the ledger) and in connection_freshness
 * (the freshness beat the same commit writes; on spotify that row is inside
 * the leased partition and an undone save restores it, so a portal's is
 * restored too). Restored 'exact' with the partition (partition-rollback).
 * [] for every other site: nothing changes there.
 */
function _ledgerScopes(accountId, platform) {
  if (!_ledgerOutsideLease(platform)) return [];
  const lease = teamCapture.leaseServiceFor(platform) || platform;
  let reg = null;
  try { reg = require('../v2/sync/edition-tables'); } catch (_) { reg = null; }
  const scopes = [];
  for (const table of ['stream_imports', 'connection_freshness']) {
    const col = (reg && reg.SERVICE_TABLES[table]) || (table === 'stream_imports' ? 'service' : 'platform_key');
    // Only a table whose row of this key falls outside the leased partition;
    // one inside it is already in the partition's own snapshot.
    if (reg && table !== 'stream_imports' && reg.serviceOf(table, { [col]: platform }) === lease) continue;
    scopes.push({ table, where: `WHERE account_id = ? AND "${col}" = ?`, params: [accountId, platform] });
  }
  return scopes;
}

/** R85(c): the can't-confirm words for this site, with or without the team lease. */
function _cantConfirmWords(platform) {
  return _leaseRequiredFor(platform) ? HELD_WORDS.E_HELD_CANT_CONFIRM : HELD_WORDS.CANT_CONFIRM_NO_LEASE;
}

/**
 * R85(a): true when the import would answer this held run "already imported"
 * by content: the ledger has a row for this artist with the content hash
 * sync-import gives this run's payload (the same payload a held save builds).
 * Read-only: one SELECT, no token staged, nothing written, nothing kept. A
 * throw (the payload, the database) is false: the run is listed as it is.
 */
function _heldContentImported(h) {
  try {
    const run = heldRun.restoreHeldRun(h, { clock: _heldNow });
    const payload = run.buildPayload({ asOf: _heldAsOf(h) });
    if (!payload) return false;
    const { payloadFileHash } = require('../sync-import');
    const { findStreamImportByHash } = require('../v2/write-models/releases');
    return !!findStreamImportByHash({ accountId: h.accountId, fileHash: payloadFileHash(payload) });
  } catch (_) { return false; }
}

/**
 * R84/R85: on a site whose ledger row lives outside the team partition that
 * holds its data (_ledgerOutsideLease: a fact about the site, whether or not
 * a lease is needed right now), true when a saved signal says the run may
 * already be saved: the R69 row (startedAt) or the import's own content hash.
 * Such a signal never removes the file there; the run can't be confirmed.
 * False on every other site, and when the checks cannot run.
 */
function _heldCantConfirm(h) {
  if (!_ledgerOutsideLease(h.platform)) return false;
  if (_heldSavedState(h) === 'yes') return true;
  return _heldContentImported(h);
}

/**
 * R75: what the list makes of the saved check. 'saved' (no lease needed:
 * R69, the file goes), 'maybe' (a lease is needed: listed as maybe saved),
 * null (not saved, or the check could not run). R84/R85: on a site whose
 * ledger row lives outside the team partition, never 'saved': a row that
 * may be saved is listed maybe saved with the can't-confirm words.
 */
function _heldListSaved(h) {
  if (_ledgerOutsideLease(h.platform)) {
    // R95a: saved with errors: listed with its own words, Save as is off. When
    // the check cannot run, the row is listed as it is (nothing is removed).
    if (_heldPartialState(h) === 'yes') return { maybe: true, canSave: false, reason: HELD_WORDS.E_HELD_SAVED_WITH_ERRORS };
    return _heldCantConfirm(h) ? { maybe: true, reason: _cantConfirmWords(h.platform) } : null;
  }
  if (_heldSavedState(h) !== 'yes') return null;
  return _leaseRequiredFor(h.platform) ? 'maybe' : 'saved';
}

/**
 * R75: a summary row marked maybe saved (canResume false; Save checks with the
 * team). R95a: canSave false turns Save as is off as well.
 */
function _maybeSavedRow(summary, words = HELD_WORDS.E_HELD_MAYBE_SAVED, { canSave = true } = {}) {
  if (!summary) return summary;
  const bad = summary.problem === 'bad-time';
  return { ...summary, maybeSaved: true, canResume: false, canSave: !bad && canSave, reason: bad ? summary.reason : words };
}

/** R95a: the summary of a portal run saved with errors (null when it cannot be summarised). */
function _savedWithErrorsRow(h) {
  try {
    return _maybeSavedRow({ ...heldRun.summarizeHeld(h, _heldNow()), open: false }, HELD_WORDS.E_HELD_SAVED_WITH_ERRORS, { canSave: false });
  } catch (_) { return null; }
}

/**
 * R75: a save is in flight for this artist and site: a held save, or a
 * window save (its local commit or its publish), even after its window closed.
 */
function _saveInFlightFor(accountId, platform) {
  const k = _heldKey(accountId, platform);
  if (heldSaving.has(k) || (windowSaving.get(k) || 0) > 0) return true;
  const c = current;
  return !!(c && c.run && c.run.accountId === accountId && c.run.platform === platform
    && (c.importing || c.importPromise || (c.heldSavesInFlight || 0) > 0));
}

/** R78: set a held file aside; the words say so only when it moved. */
function _heldSetAside(dir, accountId, platform, why) {
  const out = heldRun.setAsideOutcome(heldRun.heldPath(dir, accountId, platform), log, why);
  if (out.status === 'damaged') return _heldRefusal('E_HELD_MISMATCH', null, HELD_WORDS.SET_ASIDE);
  if (out.unavailable) return _heldRefusal('E_HELD_BUSY', heldRun.unavailableRow(accountId, platform), HELD_WORDS.UNAVAILABLE);
  return _heldRefusal('E_HELD_NONE');
}

/** An import result that committed cleanly (a partial one wrote file_hash NULL). */
function _committedClean(result) {
  return !!(result && result.ok === true && !(Array.isArray(result.errors) && result.errors.length));
}

/** True while the capture window has this artist and site's run open. */
function _windowHas(accountId, platform) {
  return !!(current && current.run && current.run.accountId === accountId && current.run.platform === platform);
}

/**
 * A window's run is held while it runs, has taken something, and no pause
 * stands (R6: the wrong-artist pause; R65: the shared-login pause, which in a
 * resumed window stops holding until it clears; a fresh window paused at open
 * has taken nothing).
 */
function _holdable(c, { closedDuringSave = false } = {}) {
  if (!c || !c.run || typeof c.run.toHeld !== 'function' || typeof c.run.hasCaptured !== 'function') return false;
  if (c.paused) return false;
  // R74: no held write while a save of this window is in progress.
  if ((c.heldSavesInFlight || 0) > 0) return false;
  if (!heldRun.isHeldKey(c.run.accountId, c.run.platform)) return false;
  // A saved run ('imported') is not held again; 'closed' is the run after
  // close(). R79 (M2): a window that closed while its save was in flight is
  // held once the save ends unsaved, so 'closed' counts then.
  const life = c.run._lifecycle;
  if (!(life === 'running' || (closedDuringSave && life === 'closed'))) return false;
  try { return c.run.hasCaptured(); } catch (_) { return false; }
}

/** R73: the run's status says when it cannot be held (null when held). */
function _setHeldProblem(c, problem) {
  if (c.heldProblem === problem) return;
  c.heldProblem = problem;
  if (current === c) { try { _pushStatus(); } catch (_) { /* status only */ } }
}

function _writeHeld(c, opts) {
  const dir = _heldDir();
  if (!dir || !_holdable(c, opts)) return false;
  // R71: a run's first held write goes ahead only when nothing is at the path
  // or what is there is this run's own file (the one it was resumed from).
  // Later writes of the same run need no re-read.
  if (!c.heldOwnsPath) {
    const owner = heldRun.heldPathOwner(dir, c.run.accountId, c.run.platform);
    if (!(owner === 'none' || (owner && owner.runId === c.run.runId))) {
      c.heldLastWrite = _heldNow();
      _setHeldProblem(c, 'in-the-way');
      log.warn(`[capture] the ${c.run.platform} run was not held: another held file is in the way`);
      return false;
    }
  }
  try {
    heldRun.saveHeld(c.run, { dir });
    c.heldLastWrite = _heldNow();
    c.heldOwnsPath = true;
    _setHeldProblem(c, null);
    return true;
  } catch (err) {
    // R64: a failed write starts the throttle like a good one, so a write
    // that keeps failing is tried at most once every HELD_THROTTLE_MS.
    c.heldLastWrite = _heldNow();
    _setHeldProblem(c, err && err.code === 'E_HELD_TOO_LARGE' ? 'too-large' : 'write-failed');
    log.warn(`[capture] the ${c.run.platform} run could not be held:`, (err && (err.code || err.message)) || 'unknown');
    return false;
  }
}

function _clearHeldTimer(c) {
  if (c && c.heldTimer) { try { heldTimers.clearTimeout(c.heldTimer); } catch (_) { /* gone */ } c.heldTimer = null; }
}

/** The run changed: hold it now, or once the 2000 ms since the last hold are up. */
function _heldChanged(c) {
  if (!c || current !== c) return;
  // R74: a change during a save is written once the save ends (if unsaved).
  if ((c.heldSavesInFlight || 0) > 0) { c.heldDirty = true; return; }
  if (!_holdable(c)) return;
  const since = c.heldLastWrite == null ? Infinity : _heldNow() - c.heldLastWrite;
  if (since >= HELD_THROTTLE_MS && !c.heldTimer) { c.heldDirty = false; _writeHeld(c); return; }
  c.heldDirty = true;
  if (c.heldTimer) return;
  c.heldTimer = heldTimers.setTimeout(() => {
    c.heldTimer = null;
    if (current !== c || !c.heldDirty) return;
    c.heldDirty = false;
    _writeHeld(c);
  }, Math.max(0, HELD_THROTTLE_MS - (Number.isFinite(since) ? since : 0)));
}

/** The window closes: hold what it has, once (nothing when it was saved or holds nothing). */
function _finalHold(c) {
  _clearHeldTimer(c);
  if (!c) return;
  c.heldDirty = false;
  _writeHeld(c);
}

/** Remove the file that holds this run (never another run's file). */
function _removeHeldRun(run) {
  const dir = _heldDir();
  if (!dir || !run) return false;
  try { return heldRun.removeHeld(run.accountId, run.platform, { dir, runId: run.runId, log }); } catch (_) { return false; }
}

/** A window run's held summary (a list row) without touching the file. */
function _liveSummary(c) {
  try {
    return { ...heldRun.summarizeHeld(heldRun.buildHeld(c.run), _heldNow()), open: true };
  } catch (_) { return null; }
}

/** The instant a held run is dated by: its last change, never past its own day. */
function _heldAsOf(h) {
  return heldRun.heldAsOf(h);
}

/**
 * The wrong-artist check on a held run (the check the window applies while
 * capturing): a refusal when the run's pages show another artist, else null.
 * @param {'saved'|'resumed'} action
 */
function _heldArtistRefusal(run, accountId, asOf, action) {
  let seen = null;
  try { seen = _payloadArtist(run.buildPayload({ asOf })); } catch (_) { seen = null; }
  if (!seen) return null;
  const target = _resolveTargetArtist(accountId);
  if (!target.refNames || !target.refNames.length) return null;
  const { namesMatch } = require('../shared/artist-match');
  if (target.refNames.some((ref) => namesMatch(seen, ref))) return null;
  return _heldRefusal('E_HELD_MISMATCH', null, `This unsaved run shows ${seen}, not ${target.displayName || 'this artist'}, so it was not ${action}.`);
}

/** The artist a run's payload names (the identity backstop's reading). */
function _payloadArtist(payload) {
  if (!payload) return null;
  return (payload.artistRef && payload.artistRef.name) ? payload.artistRef.name : (payload.artistName || null);
}

function _isCurrentPanelSender(event) {
  return !!(current && event && event.sender && current.panelView
    && event.sender.id === current.panelView.webContents.id);
}

// ── Status fan-out ────────────────────────────────────────────────────────────

/**
 * A338 / CAP-DTO — the sanitized current-page token pushed to the panel so it
 * can say "you are on Music ▸ Releases" against the guide map's urlPattern.
 *
 * Derived PURELY from `current.currentUrl`, which the host already holds (set
 * by the existing did-navigate / did-navigate-in-page listeners and already
 * used for the login-URL hint). Nothing new is observed, requested or polled:
 * this is the same string the host already logs, minus everything sensitive.
 *
 * Kept to `scheme://host/path` — userinfo, query and hash are dropped, so
 * tokens, auth codes and ids in query strings never reach the panel.
 *
 * @param {string} url
 * @returns {string|null}
 */
function _pageToken(url) {
  const raw = String(url || '');
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (!/^https?:$/.test(u.protocol)) return null;
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch (_) {
    return null;
  }
}

function _statusDto() {
  if (!current) return null;
  const status = current.run.getStatus();
  const credsStatus = credHelper.getCredentialsStatus(current.run.platform, undefined, current.credScope);
  // Autofill is only ever offered while the main frame is on the platform's
  // own hosts — never on a page the capture window was linked off to.
  let onPlatformHost = false;
  try { onPlatformHost = credHelper.isPlatformCredentialHost(current.run.platform, _mainFrameUrl(current.pageView.webContents)); } catch (_) { onPlatformHost = false; }
  const loginVisible = onPlatformHost && !!(current.onLoginPage || current.loginFieldPresent);
  // Artist scope only: the shared slot's username when this artist's slot is
  // empty. The password never leaves the main process.
  let sharedFallback = null;
  try { sharedFallback = credHelper.getSharedFallback(current.run.platform, undefined, current.credScope); } catch (_) { sharedFallback = null; }
  return {
    ...status,
    importing: current.importing,
    paused: !!current.paused,
    pauseReason: current.pauseReason || null,
    // 1.9 C7 (R73): why this run is not being held right now — null, or
    // 'too-large' | 'write-failed' | 'in-the-way'. Additive; no panel reads it yet.
    heldProblem: current.heldProblem || null,
    targetArtist: current.targetArtist || null,
    mismatchArtist: current.mismatchArtist || null,
    // w2a1i (2026-09-25, DESIGN-1.6 §5.8): the walkthrough's three context
    // fields, derived READ-ONLY from stored capture history
    // (capture-history-context.js; no request, step or page is added).
    lastSkipped: current.history ? current.history.lastSkipped : null,
    requiredByAge: current.history ? current.history.requiredByAge : null,
    nextCapture: current.nextCapture || null,
    // A338: sanitized UI context (scheme://host/path) — see _pageToken.
    pageToken: _pageToken(current.currentUrl),
    // TEMP discovery: surface the "Save view" button + a saved-shot counter.
    diag: CAPTURE_DIAG,
    diagShots: current.diagShotCount || 0,
    creds: {
      ...credsStatus,
      onLoginPage: current.onLoginPage,
      // Autofill is clickable when something is saved AND a login field is on
      // screen (incl. a two-step login's email-only first page).
      autofillReady: !!credsStatus.saved && loginVisible,
      // 'store' | 'entry' | null — something is saved but can't be read here.
      unreadable: credsStatus.unreadable || null,
      sharedUsername: sharedFallback ? sharedFallback.username : null,
      sharedAutofillReady: !!sharedFallback && loginVisible,
      // The user asked to save; the offer appears once both fields are typed.
      armed: !!current.credsArmed,
      // Last save refusal code (E_SECRETS_CORRUPT / E_SECRETS_UNAVAILABLE …).
      saveError: current.credsSaveError || null,
      // "Remember email & password?" offer — surfaced by the credential poll
      // once both fields are captured (across steps) and nothing is saved yet.
      offerPending: !!(current.pendingCreds && current.credsOffered),
    },
    // U7: present only for a team (leased) streaming capture, so the DTO of a
    // capture with the flag off is unchanged.
    ...(current.team ? { team: _teamDto(current.team) } : {}),
  };
}

function _pushStatus() {
  if (!current) return;
  const dto = _statusDto();
  try {
    if (!current.panelView.webContents.isDestroyed()) {
      current.panelView.webContents.send(PANEL.STATUS, dto);
    }
  } catch (_) { /* panel torn down mid-push */ }
  _broadcastToRenderer(dto);
}

// Push the stored renderer theme snapshot (already allowlist/value-validated
// in ipc-handlers) to the panel. Sent right after PANEL.READY arrives — and a
// later open() replaces the session, so its fresh panel re-receives it via its
// own READY. The panel applies values via CSSOM; a missed push degrades to the
// panel's static dark ladder.
function _pushTheme() {
  if (!current || !current.themeVars) return;
  try {
    if (!current.panelView.webContents.isDestroyed()) {
      current.panelView.webContents.send(PANEL.THEME, current.themeVars);
    }
  } catch (_) { /* panel torn down mid-push */ }
}

function _broadcastToRenderer(dto) {
  try {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send(CHANNELS.CAPTURE.STATUS, dto);
    }
  } catch (_) { /* test contexts without windows */ }
}

function _broadcastClosed(platform, runId, extra) {
  const dto = { runId: runId || null, platform: platform || null, state: 'closed', ...(extra || {}) };
  try {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send(CHANNELS.CAPTURE.STATUS, dto);
    }
  } catch (_) { /* ignore */ }
}

function _checkIdentityBackstop() {
  if (!current || current.paused) return;
  if (!current.targetRefNames || current.targetRefNames.length === 0) return;
  let seen = null;
  try {
    const payload = current.run.buildPayload();
    seen = (payload && payload.artistRef && payload.artistRef.name) ? payload.artistRef.name
         : (payload && payload.artistName) || null;
  } catch (_) { return; }
  if (!seen) return;
  const { namesMatch } = require('../shared/artist-match');
  const belongs = current.targetRefNames.some((ref) => namesMatch(seen, ref));
  if (!belongs) {
    current.paused = true;
    current.pauseReason = 'mismatch';
    current.mismatchArtist = seen;
    log.warn(`[capture] artist-identity backstop tripped: dashboard shows "${seen}", target "${current.targetArtist}"`);
    // 1.9 C7 (ruling R6): a run on the wrong artist is not kept; no file is
    // written while this pause stands (_holdable).
    _clearHeldTimer(current);
    current.heldDirty = false;
    _removeHeldRun(current.run);
    _pushStatus();
  }
}

// ── Layout ────────────────────────────────────────────────────────────────────

function _layout() {
  if (!current) return;
  const [w, h] = current.win.getContentSize();
  const pageWidth = Math.max(400, w - PANEL_WIDTH);
  current.pageView.setBounds({ x: 0, y: 0, width: pageWidth, height: h });
  current.panelView.setBounds({ x: pageWidth, y: 0, width: PANEL_WIDTH, height: h });
  if (current.team) _layoutOverlay(current);
}

// ── Login assist ──────────────────────────────────────────────────────────────

// The credential poll runs for the WHOLE session (not just on URL-matched
// login pages) so the assist works regardless of login style:
//   • DOM-based detection — a page is a login page when it actually shows a
//     password field, even if its URL doesn't match (SSO / redirect / unknown).
//   • cross-step accumulation — two-step logins (email page → password page)
//     never share a DOM; mergePendingCreds keeps each field sticky until both
//     are present.
//   • no navigation required — the save offer fires from the poll, so in-place
//     SPA logins (form swapped without a URL change) still surface it.
// It is strictly READ-ONLY (a querySelector read of already-rendered inputs):
// no network, no mutation, no submit — passivity intact.
function _startCredentialPoll() {
  if (!current || current.credTimer) return;
  current.credTimer = setInterval(async () => {
    if (!current) return;
    const wc = current.pageView && current.pageView.webContents;
    if (!wc || wc.isDestroyed()) return;
    let snap = null;
    try {
      const snaps = await _execAcrossAuthFrames(wc, credHelper.buildSnapshotScript(), current.run.platform);
      snap = credHelper.pickBestSnapshot(snaps);
    } catch (_) { return; /* page navigating — skip this tick */ }
    if (!current) return;
    const platform = current.run.platform;
    // Accumulate typed values across steps. Held in main-process memory ONLY
    // until saved or dismissed; never logged (the redactor masks it anyway).
    const merged = credHelper.mergePendingCreds(current.pendingCreds, snap);
    current.pendingCreds = { username: merged.username, password: merged.password };
    current.credStableTicks = merged.changed ? 0 : (current.credStableTicks + 1);
    // Strict login context (URL match OR a password field present) gates the
    // pitching DOM-capture pause + the saved-login copy. loginFieldPresent is
    // looser (any user/pass field) and only enables the Autofill button so it
    // works on a two-step login's email-only first page.
    const onLogin = credHelper.isLoginUrl(platform, current.currentUrl) || !!(snap && snap.hasForm);
    const fieldPresent = !!(snap && (snap.hasForm || snap.hasUser));
    const savedStatus = credHelper.getCredentialsStatus(platform, undefined, current.credScope);
    const offer = credHelper.shouldOfferSave({
      pending: current.pendingCreds,
      savedStatus,
      dismissed: current.credsDismissed,
      stableTicks: current.credStableTicks,
      sharedFillHash: current.sharedFillHash,
    });
    if (onLogin !== current.onLoginPage || offer !== current.credsOffered || fieldPresent !== current.loginFieldPresent) {
      current.onLoginPage = onLogin;
      current.credsOffered = offer;
      current.loginFieldPresent = fieldPresent;
      _pushStatus();
    }
  }, LOGIN_SNAPSHOT_MS);
}

function _isSharedFill(pending) {
  return !!(current && current.sharedFillHash && pending
    && credHelper.fillFingerprint(pending.username, pending.password) === current.sharedFillHash);
}

function _stopCredentialPoll() {
  if (current && current.credTimer) {
    clearInterval(current.credTimer);
    current.credTimer = null;
  }
}

/**
 * will-navigate handler for the capture pageView. Same-platform and SSO hops
 * load as before; anything else is cancelled and handed to the default
 * browser via the shared open-external URL policy (ipc-handlers).
 * Exported for tests. Never touches what is captured.
 */
function _guardCaptureNavigation(platform, event, url) {
  if (credHelper.isCaptureNavAllowed(platform, url)) return true;
  try { event.preventDefault(); } catch (_) {}
  let opened = false;
  try {
    const { _isAllowedExternalUrl } = require('../ipc-handlers');
    if (_isAllowedExternalUrl(url)) { shell.openExternal(url); opened = true; }
  } catch (err) {
    log.warn('[capture] off-platform link not opened:', err && err.message);
  }
  log.info(`[capture] off-platform navigation ${opened ? 'sent to browser' : 'blocked'}: ${_pageToken(url) || '(non-web url)'}`);
  return false;
}

function _handleNavigation(url) {
  if (!current) return;
  current.currentUrl = url;
  // Fast URL-based hint for immediate feedback; the credential poll refines
  // onLoginPage from the live DOM (and surfaces the save offer) each tick.
  const urlIsLogin = credHelper.isLoginUrl(current.run.platform, url);
  if (urlIsLogin && !current.onLoginPage) current.onLoginPage = true;
  _pushStatus();
}

// ── DOM poll (pitching platforms; READ-ONLY) ─────────────────────────────────

function _startDomPoll() {
  if (!current) return;
  const shaper = getShaper(current.run.platform);
  if (!shaper || typeof shaper.shapeDom !== 'function' || !shaper.domScript) return;
  current.domTimer = setInterval(async () => {
    if (!current) return;
    try {
      const wc = current.pageView.webContents;
      if (wc.isDestroyed() || current.onLoginPage) return;
      if (current.paused) {
        // G4: log once per session so the log shows WHEN polling was paused.
        if (!current._pausedLoggedOnce) {
          current._pausedLoggedOnce = true;
          log.info(`[capture] dom poll ticks skipped — run ${current.run.runId} is paused (reason: ${current.pauseReason || 'unknown'})`);
        }
        return;
      }
      const result = await wc.executeJavaScript(shaper.domScript, false);
      if (result) { current.run.handleDom(result); _checkIdentityBackstop(); }
    } catch (_) { /* page mid-navigation — skip tick */ }
  }, DOM_POLL_MS);
}

// ── Panel IPC (registered once; sender-validated against the live panel) ─────

function _registerPanelIpc() {
  if (panelIpcRegistered) return;
  panelIpcRegistered = true;

  ipcMain.on(PANEL.READY, (event) => {
    if (!_isCurrentPanelSender(event)) return;
    _pushTheme();
    _pushStatus();
  });

  ipcMain.on(PANEL.IMPORT, async (event) => {
    if (!_isCurrentPanelSender(event)) return;
    // importCurrentRun refuses a confirmed reader and a tombstoned artist
    // (_importRefusal) before anything is built; the refusal shows in the panel.
    await importCurrentRun().catch((err) => {
      log.error('[capture] panel-initiated import failed:', err && err.message);
    });
  });

  ipcMain.on(PANEL.AUTOFILL, async (event) => {
    if (!_isCurrentPanelSender(event) || !current) return;
    try {
      const creds = credHelper.getCredentials(current.run.platform, undefined, current.credScope);
      if (!creds) return;
      const wc = current.pageView.webContents;
      if (wc.isDestroyed()) return;
      if (!credHelper.isPlatformCredentialHost(current.run.platform, _mainFrameUrl(wc))) {
        log.warn(`[capture] autofill refused: page is not on ${current.run.platform}'s own hosts`);
        return;
      }
      // Fill-only: sets values + dispatches input events across auth frames. The USER submits.
      await _execAcrossAuthFrames(wc, credHelper.buildAutofillScript(creds.username, creds.password, credHelper.PLATFORM_HOSTS[current.run.platform]), current.run.platform);
    } catch (err) {
      log.warn('[capture] autofill failed:', err && err.message);
    }
  });

  ipcMain.on(PANEL.CREDS_SAVE, (event) => {
    if (!_isCurrentPanelSender(event) || !current) return;
    const pending = current.pendingCreds;
    if (!pending || _isSharedFill(pending)) return;
    credHelper.saveCredentials(current.run.platform, pending, undefined, current.credScope)
      .then(() => {
        if (!current) return;
        current.pendingCreds = null;
        current.credsOffered = false;
        current.credStableTicks = 0;
        current.credsArmed = false;
        current.credsSaveError = null;
      })
      .catch((err) => {
        // E_SECRETS_UNAVAILABLE etc. — drop the offer; never persist plaintext.
        // An undecryptable secrets.enc refuses the write too (setEntry reads
        // before it writes), so no other saved secret is ever overwritten.
        log.error('[capture] credential save refused:', err && err.code || (err && err.message));
        if (!current) return;
        current.pendingCreds = null;
        current.credsOffered = false;
        current.credStableTicks = 0;
        current.credsArmed = false;
        current.credsSaveError = (err && err.code) || 'E_SAVE_FAILED';
      })
      .then(() => {
        _pushStatus();
      })
      .catch((err) => {
        log.error('[capture] CREDS_SAVE pushStatus failed:', err && err.message);
      });
  });

  ipcMain.on(PANEL.AUTOFILL_SHARED, async (event) => {
    if (!_isCurrentPanelSender(event) || !current) return;
    try {
      // Re-check at click time: only an artist-scope session whose own slot is
      // empty may borrow the shared login, and only to FILL the form.
      if (!credHelper.getSharedFallback(current.run.platform, undefined, current.credScope)) return;
      const creds = credHelper.getCredentials(current.run.platform, undefined, null);
      if (!creds) return;
      const wc = current.pageView.webContents;
      if (wc.isDestroyed()) return;
      if (!credHelper.isPlatformCredentialHost(current.run.platform, _mainFrameUrl(wc))) {
        log.warn(`[capture] shared autofill refused: page is not on ${current.run.platform}'s own hosts`);
        return;
      }
      // Remember what we filled so the poll never offers to save the shared
      // login into this artist's slot (see shouldOfferSave).
      current.sharedFillHash = credHelper.fillFingerprint(creds.username, creds.password);
      await _execAcrossAuthFrames(wc, credHelper.buildAutofillScript(creds.username, creds.password, credHelper.PLATFORM_HOSTS[current.run.platform]), current.run.platform);
    } catch (err) {
      log.warn('[capture] shared autofill failed:', err && err.message);
    }
  });

  ipcMain.on(PANEL.CREDS_ARM, (event) => {
    if (!_isCurrentPanelSender(event) || !current) return;
    current.credsDismissed = false;
    current.credsSaveError = null;
    const p = current.pendingCreds;
    if (p && p.username && p.password && !_isSharedFill(p)) {
      // Both fields already typed on the page: the click IS the save. Writes
      // this session's slot only (setEntry replaces one entry in one namespace).
      credHelper.saveCredentials(current.run.platform, p, undefined, current.credScope)
        .then(() => {
          if (!current) return;
          current.pendingCreds = null;
          current.credsOffered = false;
          current.credStableTicks = 0;
          current.credsArmed = false;
        })
        .catch((err) => {
          log.error('[capture] credential save refused:', err && err.code || (err && err.message));
          if (!current) return;
          current.credsArmed = false;
          current.credsSaveError = (err && err.code) || 'E_SAVE_FAILED';
        })
        .then(() => _pushStatus())
        .catch(() => {});
      return;
    }
    current.credsArmed = true;
    _pushStatus();
  });

  ipcMain.on(PANEL.CREDS_DISMISS, (event) => {
    if (!_isCurrentPanelSender(event) || !current) return;
    // "Not now" sticks for the session so the poll doesn't immediately re-offer
    // from the still-filled form.
    current.pendingCreds = null;
    current.credsOffered = false;
    current.credsDismissed = true;
    _pushStatus();
  });

  ipcMain.on(PANEL.CREDS_FORGET, async (event) => {
    if (!_isCurrentPanelSender(event) || !current) return;
    try {
      await credHelper.clearCredentials(current.run.platform, undefined, current.credScope);
    } catch (err) {
      log.warn('[capture] credential clear failed:', err && err.message);
    }
    if (current) {
      // After forgetting, allow the save offer to reappear (the user may want to
      // re-capture a corrected login).
      current.credsDismissed = false;
      current.credStableTicks = 0;
      current.credsSaveError = null;
    }
    _pushStatus();
  });

  ipcMain.on(PANEL.CLOSE, (event) => {
    if (!_isCurrentPanelSender(event)) return;
    closeCapture();
  });

  ipcMain.on(PANEL.RESUME, (event) => {
    if (!_isCurrentPanelSender(event) || !current) return;
    current.paused = false; current.pauseReason = null; current.mismatchArtist = null;
    _pushStatus();
  });

  // TEMP discovery (CAPTURE_DIAG only): save the current platform page as a PNG,
  // tagged with its real URL (a pure read — getURL/capturePage inject nothing into
  // the page), sorted under <app>/discovery-captures/<platform>/. Lets the user
  // bank "what I see on screen" per page during a manual walk; a sidecar manifest
  // records seq/timestamp/url for navigation correlation. Read-only + passive.
  ipcMain.on(PANEL.SCREENSHOT, async (event) => {
    if (!_isCurrentPanelSender(event) || !CAPTURE_DIAG || !current) return;
    try {
      const wc = current.pageView.webContents;
      const platform = current.run.platform || 'unknown';
      const url = (typeof wc.getURL === 'function' ? wc.getURL() : '') || '';
      const img = await wc.capturePage();
      const baseDir = path.join((app && app.getAppPath && app.getAppPath()) || process.cwd(), 'discovery-captures', platform);
      fs.mkdirSync(baseDir, { recursive: true });
      current.diagShotCount = (current.diagShotCount || 0) + 1;
      const n = String(current.diagShotCount).padStart(3, '0');
      const slug = url.replace(/^https?:\/\//, '').replace(/[^a-z0-9]+/gi, '-').slice(0, 80).replace(/^-+|-+$/g, '') || 'page';
      const file = path.join(baseDir, `${n}_${slug}.png`);
      fs.writeFileSync(file, img.toPNG());
      fs.appendFileSync(path.join(baseDir, '_manifest.tsv'), `${n}\t${Date.now()}\t${url}\t${path.basename(file)}\n`);
      log.info(`[capture][diag] screenshot ${platform} #${n} -> ${file}  url=${url}`);
      _pushStatus();
    } catch (err) {
      log.error('[capture] diag screenshot failed:', err && err.message);
    }
  });
}

// ── Public surface ────────────────────────────────────────────────────────────

/**
 * Open (or replace) the capture window for one platform.
 * @param {string} accountId
 * @param {string} platform
 * @param {Record<string, string> | null} [themeVars] resolved theme tokens
 *   snapshotted by the renderer (allowlist + value-validated in ipc-handlers
 *   via validateCaptureThemeVars); pushed to the panel after PANEL.READY.
 * @param {{ resume?: boolean } | null} [opts] 1.9 C7: `resume: true` opens the
 *   window with this artist and site's held run loaded (refused with
 *   E_HELD_OTHER_DAY when it started on another day, E_HELD_NONE when there
 *   is none, E_HELD_BUSY while it is being saved).
 * @returns {{ ok: true, runId: string, sessionScope: string } | { error: string }}
 *   With the team capture lock on (U7) and a streaming platform, a Promise of
 *   the same shape (plus `lease`), or { error, code, holder? } when the
 *   service's lease could not be taken: then no window is opened at all.
 *   1.9 C7: without `resume`, an artist and site with a held run answers
 *   { ok: false, code: 'E_HELD_EXISTS', error, held } and opens nothing.
 */
function openCapture(accountId, platform, themeVars, opts = null) {
  const key = String(platform || '').toLowerCase();
  if (!isCapturePlatform(key)) return { error: `Unknown capture platform "${platform}"` };
  // Sync-wire fix round 3: while the main computer records the team cutover,
  // the window opens once it is recorded (leased) or not (unleased as before).
  if (typeof teamCapture.unleasedHeld === 'function' && teamCapture.unleasedHeld()) {
    return teamCapture.whenUnleasedSettled().then(() => openCapture(accountId, platform, themeVars, opts));
  }
  // 1.9 C7: a held run is asked about before anything opens or closes.
  const gate = _heldOpenGate(accountId, key, opts);
  if (gate && gate.ok === false) return gate;
  const openOpts = { resume: !!(gate && gate.resume) };
  if (teamCapture.teamLockApplies(key)) return _openTeamCapture(accountId, key, themeVars, openOpts);
  // A leased run open in the window ends first (after any commit in flight, with
  // its lease released). Only reachable with the flag on.
  if (current && current.team) return _endRun('released').then(() => _openCaptureWindow(accountId, key, themeVars, null, openOpts));
  return _openCaptureWindow(accountId, key, themeVars, null, openOpts);
}

/**
 * 1.9 C7: what a held run means for an open. null: open as today. { resume:
 * true }: open with the held run loaded. Otherwise a refusal (nothing opens).
 * The window's own run for this artist and site counts as held when it has
 * captured something (it is held when the window closes).
 */
function _heldOpenGate(accountId, key, opts) {
  const resume = !!(opts && opts.resume === true);
  const dir = _heldDir();
  if (!dir || !heldRun.isHeldKey(accountId, key)) return resume ? _heldRefusal('E_HELD_NONE') : null;
  // R75: a save in flight for this artist and site (a held save, or a
  // window save and its publish): nothing opens, nothing ends, nothing is read.
  if (_saveInFlightFor(accountId, key)) return _heldRefusal('E_HELD_BUSY');
  const now = _heldNow();
  if (_windowHas(accountId, key) && _holdable(current)) {
    const live = _liveSummary(current);
    if (!resume) return _heldRefusal('E_HELD_EXISTS', live);
    if (live && !live.canResume) return _heldRefusal('E_HELD_OTHER_DAY', live);
    return { resume: true }; // the window holds it as it closes, then it loads
  }
  const r = heldRun.readHeld(accountId, key, { dir, log });
  // R71: a file that cannot be read right now is never opened over.
  if (r.status === 'none' && r.unavailable) {
    return _heldRefusal('E_HELD_BUSY', heldRun.unavailableRow(accountId, key), HELD_WORDS.UNAVAILABLE);
  }
  // R72: a file that was just set aside is said so, once; nothing opens.
  if (r.status === 'damaged') return _heldRefusal('E_HELD_MISMATCH', null, HELD_WORDS.SET_ASIDE);
  if (r.status !== 'held') return resume ? _heldRefusal('E_HELD_NONE') : null;
  const outside = _ledgerOutsideLease(key);
  // R95a: a portal run saved with errors is never resumed (its file could
  // only be saved again); a plain open answers E_HELD_EXISTS as for any held
  // run, with that row. The file stays as it is.
  if (outside && _heldPartialState(r.held) === 'yes') {
    return _heldRefusal(resume ? 'E_HELD_SAVED_WITH_ERRORS' : 'E_HELD_EXISTS', _savedWithErrorsRow(r.held));
  }
  // R69: a run the database already holds a clean save of is not held any
  // more. R75: where the team lease is needed, only a save can tell (inside
  // the lease, after the catch-up): the file stays, the run is maybe saved.
  // R84/R85: on a site whose ledger row lives outside the team partition, no
  // saved signal removes the file, with or without a lease: maybe saved,
  // can't confirm (the R69 row or the import's content hash).
  const cantConfirm = outside && _heldCantConfirm(r.held);
  const savedState = outside ? null : _heldSavedState(r.held);
  const maybeSaved = cantConfirm || (savedState === 'yes' && _leaseRequiredFor(key));
  if (savedState === 'yes' && !maybeSaved) {
    heldRun.removeHeld(accountId, key, { dir, runId: r.held.runId, log });
    log.info(`[capture] held ${key} run ${r.held.runId} was already saved; its file is removed`);
    return resume ? _heldRefusal('E_HELD_NONE') : null;
  }
  const words = cantConfirm ? _cantConfirmWords(key) : null;
  let summary = null;
  try { summary = { ...heldRun.summarizeHeld(r.held, now), open: false }; } catch (_) { summary = null; }
  if (maybeSaved) summary = _maybeSavedRow(summary, words || undefined);
  if (!resume) return _heldRefusal('E_HELD_EXISTS', summary);
  if (cantConfirm) return _heldRefusal('E_HELD_CANT_CONFIRM', summary, words);
  if (maybeSaved) return _heldRefusal('E_HELD_MAYBE_SAVED', summary);
  if (summary && summary.problem === 'bad-time') return _heldRefusal('E_HELD_BAD_TIME', summary);
  if (!summary || !summary.canResume) return _heldRefusal('E_HELD_OTHER_DAY', summary);
  // R65: the wrong-artist check runs before anything is loaded or opened.
  let run;
  try { run = heldRun.restoreHeldRun(r.held, { clock: _heldNow }); } catch (_) {
    // N4: a throw here never falls through to a fresh window. readHeld has
    // just loaded this same file (R72 sets aside one that throws there), so
    // a throw now is passing: the file stays exactly as it is.
    return _heldRefusal('E_HELD_BUSY', null, HELD_WORDS.UNAVAILABLE);
  }
  const wrong = _heldArtistRefusal(run, accountId, _heldAsOf(r.held), 'resumed');
  if (wrong) return wrong;
  return { resume: true };
}

/** 1.9 C7: load this artist and site's held run for a resumed window. */
function _loadHeldRun(accountId, key) {
  const dir = _heldDir();
  if (!dir || !heldRun.isHeldKey(accountId, key)) return _heldRefusal('E_HELD_NONE');
  if (_saveInFlightFor(accountId, key)) return _heldRefusal('E_HELD_BUSY');
  const r = heldRun.readHeld(accountId, key, { dir, log });
  if (r.status === 'none' && r.unavailable) return _heldRefusal('E_HELD_BUSY', null, HELD_WORDS.UNAVAILABLE);
  if (r.status === 'damaged') return _heldRefusal('E_HELD_MISMATCH', null, HELD_WORDS.SET_ASIDE);
  if (r.status !== 'held') return _heldRefusal('E_HELD_NONE');
  const now = _heldNow();
  if (heldRun.heldTimeProblem(r.held, now)) return _heldRefusal('E_HELD_BAD_TIME');
  // R62: the day comes from startedAt in the present zone, not the header.
  // R81: a clock stepped back to before the start day is still the run's day.
  if (heldRun.heldDayOver(r.held, now)) {
    let summary = null;
    try { summary = { ...heldRun.summarizeHeld(r.held, now), open: false }; } catch (_) { summary = null; }
    return _heldRefusal('E_HELD_OTHER_DAY', summary);
  }
  try {
    return { run: heldRun.restoreHeldRun(r.held, { clock: _heldNow }) };
  } catch (err) {
    return _heldSetAside(dir, accountId, key, 'could not be loaded');
  }
}

function _openCaptureWindow(accountId, key, themeVars, leaseSnapshot, { resume = false } = {}) {

  // One capture window at a time — replace any existing session. 1.9 C7: the
  // window that closes holds its run first, so a resume of it loads it here.
  if (current) closeCapture();

  let run;
  let runId;
  if (resume) {
    const loaded = _loadHeldRun(accountId, key);
    if (!loaded.run) return loaded;
    run = loaded.run;
    runId = run.runId;
  } else {
    runId = crypto.randomUUID();
    run = new CaptureRun(key, { accountId, runId, clock: _heldNow });
  }
  const shaper = getShaper(key);

  // Resolve the partition for this (accountId, platform) pair. 'shared' =
  // persist:capture (all artists share one cookie jar); 'artist' = an isolated
  // per-artist cookie jar so different artists can hold independent logins.
  const partition = resolvePartition(accountId, key);
  const sessionScope = partition === PARTITION_SHARED ? 'shared' : 'artist';
  const titleScopeNote = sessionScope === 'artist' ? ' · separate login' : '';

  const target = _resolveTargetArtist(accountId);
  const armPause = sessionScope === 'shared';

  const win = new BaseWindow({
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    minWidth: 980 + PANEL_WIDTH,
    minHeight: 700,
    title: `Collect · ${PLATFORMS[key].label}${titleScopeNote} — Fanmetrics`,
    backgroundColor: '#101014',
  });

  // The platform page: session chosen by scope, fully sandboxed, NO preload.
  const ses = session.fromPartition(partition);
  // Passive capture never needs camera/mic/geo/notifications — deny all
  // permission requests/checks outright so a third-party dashboard can't
  // silently prompt for (or probe) device access.
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  if (typeof ses.setPermissionCheckHandler === 'function') ses.setPermissionCheckHandler(() => false);
  try {
    // Present the bundled engine's plain Chromium UA — stable across app
    // releases (only an Electron/Chromium upgrade changes it), so a platform
    // that fingerprints the UA does not see a new device each release. Strips
    // the Electron token and every app-name/version token (packaged name with
    // a space, dev fingerprinted name); invents nothing, adds no header, and
    // leaves client-hint brands alone. See capture-ua.js.
    const names = [];
    try { if (app && typeof app.getName === 'function') names.push(app.getName()); } catch (_) {}
    const ua = captureUserAgent(ses.getUserAgent(), names);
    if (ua) ses.setUserAgent(ua);
  } catch (_) { /* UA tweak is best-effort */ }

  const pageView = new WebContentsView({
    webPreferences: {
      partition,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  // Platform dashboards autoplay promo videos with sound (e.g. Spotify for
  // Artists) — capture is passive, so the page must never reach the speakers.
  if (typeof pageView.webContents.setAudioMuted === 'function') {
    pageView.webContents.setAudioMuted(true);
  }

  const panelView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'panel-preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  win.contentView.addChildView(pageView);
  win.contentView.addChildView(panelView);

  current = {
    win, pageView, panelView, run,
    observer: null, domTimer: null, credTimer: null,
    pendingCreds: null, credsOffered: false, onLoginPage: false,
    // Credential-assist state: currentUrl (login-context hint), loginFieldPresent
    // (a user/pass field is on screen — enables Autofill), credStableTicks (debounce
    // for the save offer), credsDismissed (user said "Not now" for this session).
    currentUrl: PLATFORMS[key] && PLATFORMS[key].startUrl ? PLATFORMS[key].startUrl : '',
    loginFieldPresent: false, credStableTicks: 0, credsDismissed: false,
    credsArmed: false, credsSaveError: null,
    // Fingerprint of the last shared-slot fill (artist scope); null otherwise.
    sharedFillHash: null,
    // Saved-login slot scope: per-artist sessions get their OWN credential
    // namespace (mirrors the per-artist cookie partition) so one artist's
    // saved login never shows up for — or clobbers — another's.
    credScope: sessionScope === 'artist' ? _sanitizePartitionSegment(accountId) : null,
    // Resolved partition kept so teardown can flush cookies from the RIGHT jar.
    partition,
    importing: false,
    themeVars: themeVars && typeof themeVars === 'object' && !Array.isArray(themeVars) ? themeVars : null,
    // Pause gate: shared-scope captures start paused so the user can switch to
    // the correct artist before data is accumulated.
    paused: armPause,
    pauseReason: armPause ? 'confirm' : null,
    targetArtist: target.displayName,
    targetRefNames: target.refNames,
    mismatchArtist: null,
    // w2a1i: read once at open from stored capture history (read-only).
    history: null,
    nextCapture: null,
    // U7: the in-flight import (so an ending run never cuts it) and, for a
    // leased streaming capture only, the team state. null = today's behaviour.
    importPromise: null,
    // Sync-wire fix round 3: an unleased window of the main computer before the
    // team cutover is counted while it is open (the cutover waits for it);
    // released when the window closes. null for every other window.
    unleasedRelease: !leaseSnapshot && typeof teamCapture.beginUnleasedWrite === 'function' ? teamCapture.beginUnleasedWrite(key) : null,
    // Fix round 4: whether the team cutover was already recorded at open; the
    // import refuses only when one was recorded while the window was open.
    unleasedCutoverAtOpen: !leaseSnapshot && typeof teamCapture.cutoverRecorded === 'function' ? teamCapture.cutoverRecorded() : false,
    team: leaseSnapshot ? _newTeamState(teamCapture.leaseServiceFor(key) || key, accountId, target.displayName, leaseSnapshot) : null,
    // 1.9 C7: the held-run write clock (last write, a pending write).
    // 1.9 C7: true when this window resumed a held run (R65).
    resumed: resume === true,
    heldLastWrite: null,
    // R71: true once this run's file is the one at its path (a resumed run's
    // first write checks that the file there is its own).
    heldOwnsPath: false,
    // R73: why this run cannot be held right now (null when held).
    heldProblem: null,
    // R74/R75: saves of this window in progress (a second Save click while
    // the first publishes counts too, so the first is never cut short).
    heldSavesInFlight: 0,
    heldTimer: null,
    heldDirty: false,
  };
  try {
    current.history = require('./capture-history-context').historyContext({ accountId, platform: key });
  } catch (_) { current.history = null; }
  // 1.9 C Task 10: a slow part that is not due is optional on this run, its
  // age measured as of the run's start (R88: a resumed run reads as the
  // window it came from; held-run.js restoreHeldRun judges a held run the
  // same way). No history (or a failure) leaves every part asked for.
  try {
    run.setSlowPartHistory(heldRun.slowPartAgesAtStart({ accountId, platform: key, startedAt: run.startedAt }));
  } catch (_) { /* keep the full rule */ }
  // Site-change detector (passive; see drift-sentinel.js). Observes only.
  try {
    current.driftWatcher = driftSentinel.createRunWatcher({
      dir: app.getPath('userData'),
      platform: key,
      accountId,
      runId,
      recordHealthEvent: (ev) => require('../v2/write-models/health-events').recordHealthEvent(ev),
    });
  } catch (_) { current.driftWatcher = null; }

  _layout();
  win.on('resize', _layout);

  // Status events flow to the panel + the main app renderer.
  run.onStatus(() => _pushStatus());
  // 1.9 C7: every change of this window's run is held (throttled).
  const opened = current;
  run.onStatus(() => _heldChanged(opened));

  // PASSIVE network observation for platforms with URL matchers (streaming) OR
  // a passive WebSocket lane (§5 — SubmitHub's DDP socket carries data that
  // never appears on the HTTP surface, so a shaper with zero URL matchers can
  // still need the observer attached).
  const wantsWsLane = typeof shaper.matchesSocket === 'function';
  if ((shaper.matchers && shaper.matchers.length > 0) || wantsWsLane) {
    try {
      // Endpoint-discovery diagnostic: log API-looking URLs the shaper did NOT
      // claim (deduped by path, capped per run) so unverified matchers — e.g.
      // the Spotify source-of-streams candidates — can be corrected from a real
      // session's log instead of guesses. Local log only; nothing is fetched
      // for unmatched requests.
      const seenUnmatched = new Set();
      // Logs below must never leak query/hash data (tokens, codes, PII) — strip
      // everything from the first `?` or `#` before it hits the log file.
      const stripQuery = (u) => {
        try {
          const s = String(u);
          const i = s.search(/[?#]/);
          return i === -1 ? s : s.slice(0, i);
        } catch {
          return '';
        }
      };
      const STATIC_EXT = /\.(js|css|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|otf|mp3|mp4|m3u8|map)(\?|$)/i;
      // CAPTURE_DIAG raises the cap for a thorough manual page-walk; otherwise the
      // long-standing 150 default applies.
      const unmatchedCap = (process.env.CAPTURE_DIAG || process.env.APPLE_CAPTURE_DIAG) ? 400 : 150;
      const onUnmatched = (url, method) => {
        // Passive drift watch: hand over the URL the host already saw (never fetched).
        if (current && current.run === run && !current.paused && current.driftWatcher) current.driftWatcher.unmatched(url);
        if (seenUnmatched.size >= unmatchedCap) return;
        // Skip inline data:/blob: noise (SVG icons etc.) so the cap is spent on
        // real endpoints, not base64 blobs.
        if (/^(data:|blob:)/i.test(url) || STATIC_EXT.test(url)) return;
        const key = `${method} ${String(url).split('?')[0]}`;
        if (seenUnmatched.has(key)) return;
        seenUnmatched.add(key);
        log.info(`[capture][diag] unmatched ${method} ${stripQuery(url).slice(0, 240)}`);
      };
      // TEMP discovery diagnostic (env-gated, off by default). With CAPTURE_DIAG=1
      // (APPLE_CAPTURE_DIAG kept as a back-compat alias) it logs the matched
      // URL (scheme://host/path only — query/hash stripped, so tokens/codes never
      // hit the log) for EVERY matched request on ANY streaming platform, tagged
      // with the platform key. Paired with the existing `[capture][diag] unmatched`
      // log (dropped endpoints) this gives the complete request surface during a
      // manual page-walk. Read-only: it only logs URLs the SPA already requested;
      // nothing new is fetched.
      const matchedDiag = (process.env.CAPTURE_DIAG || process.env.APPLE_CAPTURE_DIAG) ? new Set() : null;
      const observer = createCdpObserver({
        dbg: pageView.webContents.debugger,
        matches: (url, method) => shaper.matches(url, method),
        onEvent: (evt) => {
          if (matchedDiag && evt && evt.url) {
            const key = stripQuery(evt.url).slice(0, 600);
            if (!matchedDiag.has(key) && matchedDiag.size < 600) {
              matchedDiag.add(key);
              log.info(`[capture][diag] MATCHED [${run.platform}] ${decodeURIComponent(key)}`);
            }
          }
          // U7: data arriving for this capture (a matched response) is activity.
          if (current && current.run === run && current.team) _teamActivity(current, 'network');
          if (current && current.run === run && !current.paused) {
            // Passive drift watch: the response the host already matched, plus its role.
            if (current.driftWatcher && evt && evt.url) {
              let role = null;
              try { role = shaper.matches(evt.url, evt.method); } catch (_) { role = null; }
              if (role) current.driftWatcher.matched(evt, String(role));
            }
            if (run.handleResponse(evt)) _checkIdentityBackstop();
          }
        },
        onUnmatched,
        // ── Passive WS lane (§5) ────────────────────────────────────────────
        // Observe-only: the shaper decides which socket is its own, and only
        // INBOUND frames are ever seen. Nothing is ever sent on the socket.
        matchesSocket: wantsWsLane ? ((url) => shaper.matchesSocket(url)) : undefined,
        onWsFrame: wantsWsLane ? (({ payloadData }) => {
          if (current && current.run === run && !current.paused) {
            run.handleWsFrame(payloadData);
          }
        }) : undefined,
        onWsDrop: wantsWsLane ? ((reason, info) => {
          if (!current || current.run !== run) return;
          // Caps are a degradation signal, not a silent shortfall. Counts only —
          // no frame content reaches this callback.
          if (reason === 'frame-cap') run.noteDegraded('frame-cap', info);
          else if (reason === 'oversize') run.noteDegraded('frame-oversize', info);
          else if (reason === 'socket-cap') run.noteDegraded('socket-cap', info);
        }) : undefined,
        log: (msg) => log.warn(msg),
      });
      observer.attach();
      current.observer = observer;
    } catch (err) {
      log.error('[capture] CDP attach failed:', err && err.message);
    }
  }

  // Read-only DOM poll for pitching platforms.
  _startDomPoll();

  // Always-on, read-only credential assist (login detection + save offer +
  // autofill readiness) — runs the whole session regardless of login style.
  _startCredentialPoll();

  // Track navigation for the login-context hint.
  const wc = pageView.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  // Navigation guard: the window holding the logged-in capture session only
  // loads the platform's own pages (plus SSO hops). An off-platform link opens
  // in the default browser instead, through the app's external-URL policy.
  wc.on('will-navigate', (event, url) => _guardCaptureNavigation(key, event, url));
  wc.on('did-navigate', (_e, url) => _handleNavigation(url));
  wc.on('did-navigate-in-page', (_e, url) => _handleNavigation(url));
  // Cross-origin auth iframes (Apple ID on idmsa/appleid) don't fire did-navigate
  // for the main frame. Flip onLoginPage immediately when an allowlisted iframe
  // navigates into the auth host so the panel shows the Autofill button without
  // waiting for the next credential poll tick.
  wc.on('did-frame-navigate', (_e, url, _c, _t, isMainFrame) => {
    if (isMainFrame) return;
    if (_isAuthFrameHost(url) && current) { current.onLoginPage = true; _pushStatus(); }
  });

  _registerPanelIpc();

  // U7: activity, lease events and the overlay for a leased capture only.
  if (current.team) _wireTeam(current);

  // Teardown when the user closes the window directly.
  win.on('closed', () => {
    if (current && current.win === win) {
      _teardown(false);
    }
  });

  // Load both sides.
  panelView.webContents.loadFile(
    path.join(__dirname, '..', '..', 'renderer', 'social', 'capture-panel', 'panel.html'),
  );
  pageView.webContents.loadURL(PLATFORMS[key].startUrl).catch((err) => {
    log.warn('[capture] start URL load failed:', err && err.message);
  });

  log.info(`[capture] opened ${key} capture window (run ${runId}, scope=${sessionScope}, partition=${partition})${resume ? ' — resumed a held run' : ''}`);
  _pushStatus();
  return { ok: true, runId, sessionScope, ...(resume ? { resumed: true } : {}) };
}

const READER_IMPORT_REFUSAL = 'This Mac receives the team\u2019s data from the writer Mac. Imports happen on the writer Mac.';

function _userDataDirSafe() {
  try { return app && typeof app.getPath === 'function' ? app.getPath('userData') : null; } catch (_) { return null; }
}

/**
 * fix16 w-capture: why this run may not import, or null.
 *   - a CONFIRMED edition reader (electron/shared/edition-confirmed-role.js):
 *     the next edition replaces what it would write. An unknown role imports
 *     as today.
 *   - a tombstoned run.accountId (merge-move-r2-1): the rows would sit under
 *     an archived artist no screen shows. Same rule as commitSyncImport.
 * @returns {{ok:false, code:string, error:string}|null}
 */
function _importRefusal(run, { userDataDir = _userDataDirSafe(), leaseHeld = false } = {}) {
  const { isConfirmedReader } = require('../shared/edition-confirmed-role');
  // U7 (PLAN §5.2): a streaming capture made under a live lease for this run's
  // service and artist is the one import a reader makes; it travels as that
  // service's partition, which the next base edition never replaces.
  if (!leaseHeld && isConfirmedReader({ userDataDir })) {
    return { ok: false, code: 'E_READER_READ_ONLY', error: READER_IMPORT_REFUSAL };
  }
  const accountId = run && run.accountId;
  const { tombstonedImportRefusal } = require('../sync-import');
  const tomb = tombstonedImportRefusal(accountId);
  if (tomb) return { ok: false, code: 'E_IMPORT_TOMBSTONED', error: tomb };
  return null;
}

/**
 * Import everything captured so far through the existing sync-import ingest.
 * Used by both the panel button and the renderer CAPTURE.IMPORT channel.
 * @returns {Promise<object>} sync-import commit result or { error }
 */
async function importCurrentRun(expectedRunId) {
  const c = current;
  const run = c && c.run;
  const mine = !!(c && run && (!expectedRunId || run.runId === expectedRunId));
  // R75: a second Save while the first (or its publish) is in flight neither
  // writes the held file nor cuts the first save's in-flight mark short.
  const already = mine && !!(c.importing || c.importPromise || (c.heldSavesInFlight || 0) > 0);
  if (mine && !already) {
    // R65: while the shared-login pause stands in a resumed window, its save
    // is refused (the pause accumulates nothing; a resumed run arrives with
    // data, so the pause must also stop the save). Same words as the pause.
    if (c.resumed && c.paused && c.pauseReason === 'confirm') {
      const where = (PLATFORMS[run.platform] && PLATFORMS[run.platform].label) || run.platform;
      const paused = { error: `Paused. Select ${c.targetArtist || 'the target artist'} in ${where}'s artist switcher, then resume. Nothing was saved.` };
      try { run.markImported({ ok: false, error: paused.error }); _pushStatus(); } catch (_) { /* status only; the refusal stands */ }
      return paused;
    }
    _holdBeforeSave(c);
  }
  const key = mine ? _heldKey(run.accountId, run.platform) : null;
  if (mine) {
    c.heldSavesInFlight = (c.heldSavesInFlight || 0) + 1;
    windowSaving.set(key, (windowSaving.get(key) || 0) + 1);
  }
  let result;
  try {
    result = await _importOpenRun(expectedRunId);
  } finally {
    if (mine) {
      c.heldSavesInFlight = Math.max(0, (c.heldSavesInFlight || 0) - 1);
      const n = (windowSaving.get(key) || 1) - 1;
      if (n > 0) windowSaving.set(key, n); else windowSaving.delete(key);
    }
  }
  // 1.9 C7: the held file goes only once the import has committed cleanly
  // (and, for a team run, reached the team server; an undone one stays
  // held). R69: a partial import (errors; file_hash NULL on the ledger) is
  // not a save: the file stays and the run can be saved again.
  if (run && _committedClean(result)) {
    _removeHeldRun(run);
    if (mine) _setHeldProblem(c, null); // R79 (M3)
  } else if (mine && c.heldSavesInFlight === 0 && (c.heldDirty || current !== c)) {
    // R74: changes that came during the save are held once, if still unsaved.
    // R79 (M2): a window that closed during the save is held once more now
    // (its close could not write while the save was in flight).
    c.heldDirty = false;
    _writeHeld(c, { closedDuringSave: current !== c });
  }
  return result;
}

/**
 * R60: at the moment a window save commits, the held file is exactly the run
 * being saved, or absent. Any pending throttled write is cancelled and the
 * run is written now; when that write cannot be made, the file is removed.
 * A later save of that file is then the same capture, which the import's own
 * duplicate check answers with alreadyImported.
 */
function _holdBeforeSave(c) {
  _clearHeldTimer(c);
  c.heldDirty = false;
  if (!_holdable(c)) return;
  if (!_writeHeld(c)) _removeHeldRun(c.run);
}

async function _importOpenRun(expectedRunId) {
  if (!current) return { error: 'No capture session is open' };
  const { run } = current;
  if (expectedRunId && run.runId !== expectedRunId) {
    return { error: 'Capture run id mismatch (window was reopened)' };
  }
  if (current.importing) return { error: 'Import already in progress' };
  if (current.team) return _importTeamRun(current);
  if (current.unleasedRelease) return _importUnleased(current, run);
  return _importLocal(run);
}

// Sync-wire fix round 3: the import of a window opened unleased (the main
// computer before the team cutover). Counted until it lands, even when the
// window closes first. Checked again here: once the team switched to shared
// streaming history this window's rows would reach no one, so nothing is saved.
// Fix round 4: refused only when the cutover was recorded WHILE the window was
// open (its record at open vs now). Sync stopped or paused, the main computer
// standing unknown, or team capture switched off since: imported as before.
const UNLEASED_WINDOW_STALE = 'This capture was not saved: the team switched to shared streaming history while this window was open. Close it and capture again.';
function _cutoverSinceOpen(c) {
  if (typeof teamCapture.cutoverRecorded !== 'function') return false;
  return !(c && c.unleasedCutoverAtOpen === true) && teamCapture.cutoverRecorded() === true;
}
async function _importUnleased(c, run) {
  if (_cutoverSinceOpen(c)) {
    try { run.markImported({ ok: false, error: UNLEASED_WINDOW_STALE }); _pushStatus(); } catch (_) { /* status only */ }
    return { error: UNLEASED_WINDOW_STALE, code: 'E_CAPTURE_CUTOVER' };
  }
  const release = teamCapture.beginUnleasedWrite(run.platform, { force: true });
  try { return await _importLocal(run); } finally { if (release) release(); }
}

async function _importLocal(run, { leaseHeld = false } = {}) {
  // fix16 w-capture: a window opened before this Mac became a confirmed reader,
  // or before its artist was merged away / removed, must not import. Checked
  // before anything is built or staged; the panel shows the reason.
  const refusal = _importRefusal(run, { leaseHeld });
  if (refusal) {
    try {
      run.markImported({ ok: false, error: refusal.error });
      _pushStatus();
    } catch (_) { /* status only; the refusal still stands */ }
    return refusal;
  }

  const payload = run.buildPayload();
  if (!payload) return { error: 'Nothing captured yet' };
  if (!current || current.run !== run) return { error: 'No capture session is open' };

  // CAP-3: register the capture import with the scrape-gate so a destructive
  // mutation (removeAccount / per-platform purge / workspace import) can't race
  // an in-flight commit. beginScrape makes the gate's drain wait for us; if a
  // destructive op is ALREADY pending for this account, bail honestly rather
  // than write rows that are about to be purged.
  const scrapeGate = require('../scrape-gate');
  if (scrapeGate.isDestructivePending(run.accountId)) {
    return { error: 'A data operation is in progress for this artist — try the import again in a moment.' };
  }

  current.importing = true;
  scrapeGate.beginScrape(run.accountId);
  _pushStatus();
  try {
    const { buildSyncPreview, commitSyncImport } = require('../sync-import');
    const { withLock, LOCK_RELEASES } = require('../shared/locks');

    const preview = buildSyncPreview(run.accountId, payload);
    if (preview.error) {
      // Surface the block in the panel so the user sees the error without
      // having to switch to the sync screen. ok:false keeps lifecycle 'running'
      // so the Import button stays live for a retry.
      run.markImported({ ok: false, error: preview.error });
      return { error: preview.error };
    }
    if (!preview.token) {
      // Content-hash hit: this exact capture already landed. Honest no-op.
      const result = { ok: true, alreadyImported: true, imported: 0, updated: 0, skipped: 0, errors: [] };
      run.markImported(result);
      return result;
    }

    const result = await withLock(LOCK_RELEASES(run.accountId), () =>
      commitSyncImport(run.accountId, preview.token));
    if (result) {
      // Always mark — markImported already keeps lifecycle 'running' for ok:false
      // so the Import button stays live for a retry. For ok:false results from
      // commitSyncImport, the errors array holds the reason; map it to the `error`
      // field so the panel's existing error-banner branch (importResult.error) fires.
      const toMark = (!result.ok && !result.error)
        ? { ...result, error: `Import FAILED — nothing was saved: ${(result.errors && result.errors[0]) || 'unknown error'}. You can retry Finish & Import.` }
        : result;
      // w2a1i: the "Next capture" card — the queue re-read (read-only) now
      // that this capture is stored. Set before markImported pushes status.
      if (result.ok && current && current.run === run) {
        try { current.nextCapture = require('./capture-history-context').nextCaptureFor({ accountId: run.accountId }); } catch (_) { current.nextCapture = null; }
      }
      run.markImported(toMark);
    }
    return result;
  } catch (err) {
    log.error('[capture] import failed:', err && err.message);
    return { error: err && err.message ? err.message : 'Import failed' };
  } finally {
    scrapeGate.endScrape(run.accountId);
    if (current && current.run === run) {
      current.importing = false;
      _pushStatus();
    }
  }
}

// ── U7: team capture lock (PLAN-TEAM-SYNC §3.4, §5.2) ────────────────────────
//
// Everything below runs only when teamCapture.teamLockApplies(platform) was
// true at open, i.e. the flag is on, a lease manager is configured and the
// platform is a for-Artists streaming service. `current.team` is null
// otherwise and none of these paths is reached.
//
// Ordering rules ("never cut a commit in half"):
//   - an import runs entirely inside lease.runCommit (local commit, then the
//     U6 publish), so the manager defers idle / cap while it runs;
//   - _endRun awaits the in-flight import before tearing the window down;
//   - the lease is released from _teardown, and the manager itself waits for a
//     commit in flight before telling the server.

function _teamLease() { return teamCapture.teamConfig().lease; }

function _newTeamState(service, accountId, artistName, lease) {
  return {
    service, accountId,
    artistId: (lease && lease.artistId) || accountId,
    artistName: artistName || null,
    leaseId: lease && lease.leaseId ? lease.leaseId : null,
    startedAt: lease && Number.isFinite(lease.startedAt) ? lease.startedAt : null,
    hardCapAt: lease && Number.isFinite(lease.hardCapAt) ? lease.hardCapAt : null,
    warning: null,          // 'idle' | 'cap' | null
    endsAt: null,
    totalMs: null,
    capHidden: false,       // "Not yet" on the cap overlay
    connectionWarning: false,
    shareState: null,       // 'sharing' | 'shared' | 'failed' | null
    shareError: null,
    shareCode: null,
    ending: false,
    endReason: null,
    endPromise: null,
    releasePromise: null,
    inFlight: null,
    overlayView: null,
    overlayReady: false,
    overlayBusy: false,
    unsubs: [],
    lastPing: 0,
  };
}

function _teamDto(t) {
  return {
    service: t.service,
    startedAt: t.startedAt,
    hardCapAt: t.hardCapAt,
    warning: t.warning,
    endsAt: t.endsAt,
    connectionWarning: !!t.connectionWarning,
    shareState: t.shareState,
    shareError: t.shareError,
    ending: !!t.ending,
    endReason: t.endReason,
  };
}

async function _openTeamCapture(accountId, key, themeVars, openOpts = {}) {
  const cfg = teamCapture.teamConfig();
  const lease = cfg.lease;
  // The lease service: the streaming service itself, or 'pitches' for any
  // pitching portal (owner ruling 2026-10-19). Partition and publish follow it.
  const service = teamCapture.leaseServiceFor(key) || key;
  const label = teamCapture.serviceShortLabel(service);
  // Review F3: the flags are on but no lease manager is connected (signed out,
  // a start failure): no window, a plain reason, never an unleased capture.
  if (!lease || typeof lease.acquire !== 'function') {
    log.info(`[capture] ${key} capture not opened: no team lock connected`);
    return { error: teamCapture.leaseRefusalMessage(service, { code: 'E_LEASE_OFFLINE', reason: 'signed_out' }), code: 'E_LEASE_OFFLINE' };
  }
  // One capture window at a time, as today: the open one ends first (its
  // lease, if any, is released) so this service's lease can be taken.
  if (current) await _endRun('released');
  // The lease is taken for the SERVER artist (U6 serviceEditions.resolveArtistId):
  // the capture_leases row, the catch-up and the publish all name that uuid.
  // Without a resolver (tests, flag-off wiring) the account id stands in.
  let artistId = accountId;
  if (typeof cfg.resolveArtistId === 'function') {
    try { artistId = await cfg.resolveArtistId(accountId); } catch (_) { artistId = null; }
    if (!artistId) {
      log.info(`[capture] ${key} capture not opened: the artist has no team id yet`);
      return { error: teamCapture.leaseRefusalMessage(service, { code: 'E_SERVICE_NO_ARTIST' }), code: 'E_SERVICE_NO_ARTIST' };
    }
  }
  let res;
  try {
    res = await lease.acquire({ service, accountId, artistId });
  } catch (err) {
    res = { ok: false, code: 'E_LEASE_OFFLINE', reason: 'network' };
  }
  if (!res || !res.ok || !res.lease) {
    const out = { error: teamCapture.leaseRefusalMessage(service, res), code: (res && res.code) || 'E_LEASE_OFFLINE' };
    if (res && res.holder) out.holder = res.holder;
    log.info(`[capture] ${key} capture not opened: no lease (${out.code})`);
    return out;
  }
  // §5.3b: this computer's own reorganisation still holds the partition.
  let heldHere = false;
  try { heldHere = require('../team/bundle-run').journalCovers(teamCapture.servicePartition(accountId, service), { teamCapture }); } catch (_) { heldHere = true; }
  if (heldHere) {
    try { await lease.release('released'); } catch (_) { /* best effort */ }
    return { error: `The ${label} capture could not start: a reorganisation on this computer is still being confirmed with the team. It settles on its own when this computer is back online.`, code: 'E_BUNDLE_UNFINISHED' };
  }
  if (cfg.catchUp) {
    try {
      await cfg.catchUp(teamCapture.servicePartition(accountId, service), res.lease);
    } catch (err) {
      try { await lease.release('released'); } catch (_) { /* best effort */ }
      const code = (err && err.code) || 'E_SERVICE_CATCHUP';
      log.info(`[capture] ${key} capture not opened: catch-up refused (${code}); lease released`);
      // r11: an owner's reorganisation holding this artist, named, in plain words.
      if (code === 'E_SERVICE_BUNDLE_HELD' || (err && err.stuck === true)) {
        const who = _resolveTargetArtist(accountId).displayName;
        return { error: teamCapture.reorganisationHeldWords(`The ${label} capture could not start`, who, err), code, ...(err && err.stuck ? { stuck: true } : {}) };
      }
      if (code === 'E_SERVICE_SERVER_RESET') {
        return { error: `The ${label} capture could not start: the team server has none of the ${label} numbers this computer already shared. Team streaming sync needs a reset on this computer first.`, code };
      }
      return { error: `The ${label} capture could not start: this computer could not catch up with the team's latest ${label} numbers first, so nothing was opened. Try again in a moment.`, code };
    }
  }
  let opened;
  try {
    opened = _openCaptureWindow(accountId, key, themeVars, res.lease, openOpts);
  } catch (err) {
    opened = { error: (err && err.message) || 'The capture window could not open' };
  }
  if (!opened || !opened.ok) {
    try { await lease.release('released'); } catch (_) { /* best effort */ }
    return opened;
  }
  return { ...opened, lease: { service, startedAt: res.lease.startedAt || null, hardCapAt: res.lease.hardCapAt || null } };
}

function _wireTeam(c) {
  const t = c.team;
  const lease = _teamLease();
  // Activity: real input in either view; navigation and loads in the page.
  // Focusing the window produces no input-event, so it never counts.
  const onInput = (_e, input) => { if (teamCapture.isActivityInput(input)) _teamActivity(c, 'input'); };
  for (const v of [c.pageView, c.panelView]) {
    try { v.webContents.on('input-event', onInput); } catch (_) { /* older Electron: no input-event */ }
  }
  const pwc = c.pageView.webContents;
  const onNav = () => _teamActivity(c, 'nav');
  for (const ev of ['did-navigate', 'did-navigate-in-page', 'did-start-loading']) {
    try { pwc.on(ev, onNav); } catch (_) { /* ignore */ }
  }
  const mine = (p) => current === c && c.team === t && (!p || !p.service || p.service === t.service);
  const sub = (ev, fn) => { try { const off = lease.on(ev, fn); if (typeof off === 'function') t.unsubs.push(off); } catch (_) { /* ignore */ } };
  sub('idle_warning', (p) => { if (mine(p)) _teamWarn(c, 'idle', p && p.endsInMs); });
  sub('idle_cleared', (p) => { if (mine(p) && t.warning === 'idle') _teamClearWarning(c); });
  sub('cap_warning', (p) => { if (mine(p)) _teamWarn(c, 'cap', p && p.endsInMs); });
  sub('ending', (p) => { if (mine(p)) void _endRun((p && p.reason) || 'idle'); });
  sub('lost', (p) => { if (mine(p)) void _endRun('lost', (p && p.reason) || null); });
  sub('connection_warning', (p) => { if (mine(p)) { t.connectionWarning = true; _pushStatus(); } });
  sub('connection_restored', (p) => { if (mine(p)) { t.connectionWarning = false; _pushStatus(); } });
  _registerOverlayIpc();
}

/**
 * kind 'input' (keyboard, pointer, scroll), 'nav' (navigation, page load) or
 * 'network' (a response this capture matched). Once the countdown shows, only
 * real input dismisses it: a page that keeps loading on its own never does.
 */
function _teamActivity(c = current, kind = 'input') {
  if (!c || current !== c || !c.team || c.team.ending) return;
  const t = c.team;
  if (t.warning && kind !== 'input') return;
  const now = Date.now();
  if (!t.warning && now - t.lastPing < 500) return;
  t.lastPing = now;
  try { _teamLease().activity(); } catch (_) { /* manager gone */ }
}

function _teamWarn(c, mode, endsInMs) {
  const t = c.team;
  if (!t || t.ending) return;
  if (mode === 'cap' && t.capHidden) return;
  const ms = Number.isFinite(endsInMs) ? Math.max(0, endsInMs) : 60 * 1000;
  const endsAt = Date.now() + ms;
  // Two warnings at once: show the one that ends first.
  if (t.warning && t.warning !== mode && Number.isFinite(t.endsAt) && t.endsAt <= endsAt) return;
  t.warning = mode;
  t.endsAt = endsAt;
  t.totalMs = Math.max(ms, 60 * 1000);
  _raiseCaptureWindow(c);
  _showOverlay(c);
  _pushStatus();
}

function _teamClearWarning(c) {
  const t = c && c.team;
  if (!t || !t.warning) return;
  t.warning = null;
  t.endsAt = null;
  t.totalMs = null;
  _hideOverlay(c);
  _pushStatus();
}

/** Front and centre on the display the user is on, plus a dock bounce. */
function _raiseCaptureWindow(c) {
  const { win } = c;
  try { if (typeof win.isMinimized === 'function' && win.isMinimized()) win.restore(); } catch (_) {}
  try { win.show(); } catch (_) {}
  try { if (typeof win.moveTop === 'function') win.moveTop(); } catch (_) {}
  try { win.focus(); } catch (_) {}
  _centerOnActiveDisplay(win);
  try {
    if (app && app.dock && typeof app.dock.bounce === 'function') app.dock.bounce('critical');
    else if (typeof win.flashFrame === 'function') win.flashFrame(true);
  } catch (_) {}
  // Test copies never take focus (SA_UNATTENDED); the real app comes forward.
  if (process.env.SA_UNATTENDED !== '1') {
    try { if (app && typeof app.focus === 'function') app.focus({ steal: true }); } catch (_) {}
  }
}

function _centerOnActiveDisplay(win) {
  try {
    const scr = electron.screen;
    if (scr && typeof scr.getCursorScreenPoint === 'function' && typeof scr.getDisplayNearestPoint === 'function'
      && typeof win.getBounds === 'function' && typeof win.setBounds === 'function') {
      const wa = scr.getDisplayNearestPoint(scr.getCursorScreenPoint()).workArea;
      const b = win.getBounds();
      const width = Math.min(b.width, wa.width);
      const height = Math.min(b.height, wa.height);
      win.setBounds({
        x: Math.round(wa.x + (wa.width - width) / 2),
        y: Math.round(wa.y + (wa.height - height) / 2),
        width, height,
      }, true);
      return;
    }
  } catch (_) { /* fall back to the window's own centring */ }
  try { if (typeof win.center === 'function') win.center(); } catch (_) {}
}

// The overlay is its own sandboxed view above the page: a local file, its own
// preload, no network, nothing injected into (or read from) the platform page.
function _ensureOverlay(c) {
  const t = c.team;
  if (t.overlayView) return t.overlayView;
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'overlay-preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  try { if (typeof view.setBackgroundColor === 'function') view.setBackgroundColor('#00000000'); } catch (_) {}
  const wc = view.webContents;
  try { wc.setWindowOpenHandler(() => ({ action: 'deny' })); } catch (_) {}
  try { wc.on('will-navigate', (e) => { try { e.preventDefault(); } catch (_) {} }); } catch (_) {}
  t.overlayView = view;
  t.overlayReady = false;
  try {
    const loading = wc.loadFile(path.join(__dirname, 'overlay', 'overlay.html'));
    if (loading && typeof loading.catch === 'function') loading.catch(() => {});
  } catch (_) {}
  return view;
}

function _layoutOverlay(c) {
  const t = c && c.team;
  if (!t || !t.overlayView) return;
  try {
    const [w, h] = c.win.getContentSize();
    t.overlayView.setBounds({ x: 0, y: 0, width: w, height: h });
  } catch (_) {}
}

function _showOverlay(c) {
  const view = _ensureOverlay(c);
  // (Re-)adding a child view puts it on top of the page and the panel.
  try { c.win.contentView.addChildView(view); } catch (_) {}
  _layoutOverlay(c);
  try { if (typeof view.setVisible === 'function') view.setVisible(true); } catch (_) {}
  try { if (typeof view.webContents.focus === 'function') view.webContents.focus(); } catch (_) {}
  _pushOverlayState(c);
}

function _hideOverlay(c) {
  const t = c && c.team;
  if (!t || !t.overlayView) return;
  _pushOverlayState(c);
  try {
    if (typeof t.overlayView.setVisible === 'function') t.overlayView.setVisible(false);
    else c.win.contentView.removeChildView(t.overlayView);
  } catch (_) {}
}

function _overlayState(c) {
  const t = c.team;
  return {
    visible: !!t.warning,
    mode: t.warning,
    endsAt: t.endsAt,
    totalMs: t.totalMs || 60 * 1000,
    serviceLabel: teamCapture.serviceShortLabel(t.service),
    artistName: t.artistName || null,
    theme: teamCapture.themeModeOf(c.themeVars),
    busy: !!t.overlayBusy,
  };
}

function _pushOverlayState(c) {
  const t = c && c.team;
  if (!t || !t.overlayView || !t.overlayReady) return;
  try {
    const wc = t.overlayView.webContents;
    if (!wc.isDestroyed()) wc.send(OVERLAY.STATE, _overlayState(c));
  } catch (_) { /* overlay torn down mid-push */ }
}

let overlayIpcRegistered = false;

function _isCurrentOverlaySender(event) {
  return !!(current && current.team && current.team.overlayView && event && event.sender
    && event.sender.id === current.team.overlayView.webContents.id);
}

function _registerOverlayIpc() {
  if (overlayIpcRegistered) return;
  overlayIpcRegistered = true;
  ipcMain.on(OVERLAY.READY, (event) => {
    if (!_isCurrentOverlaySender(event)) return;
    current.team.overlayReady = true;
    _pushOverlayState(current);
  });
  ipcMain.on(OVERLAY.KEEP, (event) => {
    if (!_isCurrentOverlaySender(event)) return;
    _overlayKeepGoing(current);
  });
  ipcMain.on(OVERLAY.SUBMIT, (event) => {
    if (!_isCurrentOverlaySender(event)) return;
    _overlaySubmit(current).catch((err) => log.error('[capture] overlay submit failed:', err && err.message));
  });
}

function _overlayKeepGoing(c) {
  const t = c && c.team;
  if (!t || t.overlayBusy || !t.warning) return;
  if (t.warning === 'cap') {
    // The cap cannot be extended: "Not yet" only hides the reminder.
    t.capHidden = true;
    _teamClearWarning(c);
    return;
  }
  t.lastPing = Date.now();
  try { _teamLease().activity(); } catch (_) {}
  if (t.warning === 'idle') _teamClearWarning(c);
}

/** "Submit capture": import (commit + share) under the lease, then close. */
async function _overlaySubmit(c) {
  const t = c && c.team;
  if (!t || t.overlayBusy || t.ending) return;
  t.overlayBusy = true;
  _pushOverlayState(c);
  let result;
  try { result = await importCurrentRun(); } catch (err) { result = { error: (err && err.message) || 'Import failed' }; }
  if (current !== c) return;
  t.overlayBusy = false;
  if (result && !result.error && result.ok !== false) {
    await _endRun('released');
    return;
  }
  // The import did not land: the run goes on and the panel says why.
  _teamClearWarning(c);
  _pushOverlayState(c);
}

async function _importTeamRun(c) {
  const t = c.team;
  const run = c.run;
  const refuse = (code) => {
    const r = { ok: false, code, error: teamCapture.commitRefusalMessage(t.service, code) };
    try { if (current === c) { run.markImported({ ok: false, error: r.error }); _pushStatus(); } } catch (_) {}
    return r;
  };
  if (t.ending) return refuse('E_LEASE_ENDING');
  if (t.inFlight) return { error: 'Import already in progress' };
  const lease = _teamLease();
  const work = (async () => {
    const res = await lease.runCommit(async (leaseCtx) => {
      // Review F1: snapshot the partition first, so an import the team server
      // never gets is undone exactly (left here, the next catch-up deletes it).
      const leaseRun = require('../team/service-lease-run');
      let snapshot;
      try {
        // R80: a pitch portal's ledger and freshness rows live outside the
        // leased partition; they are undone with it (no extra scope elsewhere).
        const extraScopes = _ledgerScopes(t.accountId, run.platform);
        snapshot = leaseRun.snapshotForLease({ service: t.service, accountId: t.accountId, ...(extraScopes.length ? { extraScopes } : {}) });
      } catch (_) {
        const r = { ok: false, error: `The ${teamCapture.serviceShortLabel(t.service)} import did not run: this computer could not prepare it safely, so nothing was saved.` };
        try { run.markImported(r); } catch (_) { /* status only */ }
        return r;
      }
      let result;
      try {
        result = await _importLocal(run, { leaseHeld: _leaseMatches(t) });
      } catch (err) {
        try { require('../team/partition-rollback').restoreServicePartition(snapshot.db, snapshot.snap); } catch (_) { /* the throw stands */ }
        throw err;
      }
      if (result && result.ok === true && (!result.alreadyImported || t.shareState === 'failed')) {
        await _publishTeamImport(c, t, leaseCtx, result, snapshot);
        if (t.shareState === 'failed') {
          const undone = { ok: false, code: t.shareCode || 'E_SERVICE_NOT_SHARED', error: t.shareError };
          try { run.markImportUndone(undone); } catch (_) { /* status only */ }
          return undone;
        }
      }
      return result;
    });
    if (!res || !res.ok) return refuse((res && res.code) || 'E_LEASE_NONE');
    return res.value;
  })();
  t.inFlight = work;
  c.importPromise = work;
  try {
    return await work;
  } finally {
    if (t.inFlight === work) t.inFlight = null;
    if (c.importPromise === work) c.importPromise = null;
    if (current === c) _pushStatus();
  }
}

function _leaseMatches(t) {
  try {
    const cur = _teamLease().current();
    return !!(cur && cur.service === t.service && String(cur.artistId) === String(t.artistId));
  } catch (_) { return false; }
}

// U6 seam (PLAN §5.3): servicePublisher.publishNow(partition, lease), injected
// through team-capture.configureTeamCapture. Review F1: a failed publish is
// retried while the lease is held; still failing, the import is UNDONE from
// `snapshot` and the panel says "Couldn't reach the team server — nothing was
// saved. Try again." (shareState 'failed'; the caller turns it into ok:false).
async function _publishTeamImport(c, t, leaseCtx, result, snapshot) {
  const partition = teamCapture.servicePartition(t.accountId, t.service);
  t.shareState = 'sharing';
  t.shareError = null;
  t.shareCode = null;
  if (current === c) _pushStatus();
  const { publishOrRollBack } = require('../team/service-lease-run');
  let out;
  try {
    out = await publishOrRollBack({ partition, ctx: leaseCtx, accountId: t.accountId, snapshot, lease: _teamLease() }, { log });
  } catch (err) {
    out = { shared: false, rolledBack: false, code: 'E_SERVICE_ROLLBACK', error: teamCapture.shareFailureMessage() };
  }
  if (out && out.shared) {
    t.shareState = 'shared';
    result.shared = true;
    return;
  }
  t.shareState = 'failed';
  t.shareCode = (out && out.code) || 'E_SERVICE_NOT_SHARED';
  t.shareError = (out && out.error) || teamCapture.shareFailureMessage();
  log.warn(`[capture] ${t.service} import not shared (${t.shareCode}); ${out && out.rolledBack ? 'undone on this computer' : 'undo failed'}`);
  result.shared = false;
  result.shareError = t.shareError;
}

/**
 * End the current run. A team run waits for its in-flight import (local
 * commit and publish) before the window is torn down and the lease released;
 * anything captured but not imported is held (1.9 C7) as the window closes.
 */
function _endRun(reason, detail = null) {
  const c = current;
  if (!c) return Promise.resolve();
  const t = c.team;
  if (t) {
    if (t.endPromise) return t.endPromise;
    t.ending = true;
    t.endReason = detail || reason;
  }
  const p = (async () => {
    if (t) _pushStatus();
    if (c.importPromise) { try { await c.importPromise; } catch (_) { /* reported by the import */ } }
    if (current === c) _teardown(true, { reason, detail });
    if (t && t.releasePromise) { try { await t.releasePromise; } catch (_) { /* best effort */ } }
  })();
  if (t) t.endPromise = p;
  return p;
}

/** Unsubscribe, close the overlay, release the lease. Called by _teardown. */
function _teardownTeam(c, end) {
  const t = c.team;
  for (const off of t.unsubs.splice(0)) { try { off(); } catch (_) {} }
  if (t.overlayView) {
    try { if (!t.overlayView.webContents.isDestroyed()) t.overlayView.webContents.close(); } catch (_) {}
  }
  const reason = end && end.reason ? end.reason : 'released';
  const why = ['released', 'idle', 'cap', 'lost'].includes(reason) ? reason : 'released';
  try {
    t.releasePromise = Promise.resolve(_teamLease().release(why)).catch((err) => {
      log.warn('[capture] lease release failed:', err && err.message);
    });
  } catch (err) {
    t.releasePromise = Promise.resolve();
  }
  const endReason = why === 'lost' ? ((end && end.detail) || 'lost') : why;
  return {
    team: {
      service: t.service,
      endReason,
      message: why === 'released' ? null : teamCapture.endMessage(t.service, endReason),
      shareState: t.shareState,
      shareError: t.shareError,
    },
  };
}

function _teardown(destroyWindow, end = null) {
  if (!current) return;
  const { win, pageView, panelView, observer, domTimer, run } = current;
  // U7: a leased capture releases its lease (after any commit in flight).
  const teamClosed = current.team ? _teardownTeam(current, end) : null;
  const platform = run.platform;
  const runId = run.runId;
  // G4: save close-time diagnostics before current is nulled.
  let _closeLog = null;
  try {
    const st = run.getStatus();
    const satisfiedRoles = st.steps.filter((s) => s.state === 'satisfied').map((s) => s.role).join(',') || 'none';
    const partialRoles = (st.partialSteps || []).join(',') || 'none';
    const feed = st.steps.find((s) => s.role === 'responseFeed');
    const cardCount = feed && feed.observed != null
      ? `${feed.observed}${feed.expected != null ? `/${feed.expected}` : '/?'}`
      : '?';
    const bandNameKnown = st.counts.bandNameKnown;
    const importAttempted = st.state !== 'running';
    const pausedAtClose = current.paused;
    const pauseReason = current.pauseReason || null;
    const degraded = st.degraded && st.degraded.is ? st.degraded.reasons.join('+') : 'no';
    _closeLog = `roles:[${satisfiedRoles}] partial:[${partialRoles}] complete:${st.complete} degraded:${degraded} paused:${pausedAtClose}${pauseReason ? `(${pauseReason})` : ''} cards:${cardCount} bandName:${bandNameKnown ?? 'n/a'} importAttempted:${importAttempted}`;
  } catch (_) {}
  if (observer) { try { observer.detach(); } catch (_) {} }
  // Site-change detector: close the run's fingerprint watch (records health events).
  if (current.driftWatcher && !current.paused) {
    try {
      const st = run.getStatus();
      const rs = run._state || {};
      current.driftWatcher.close({
        unknownWindows: rs._unknownWindows,
        parseIssues: rs._parseIssues,
        degradedReasons: st.degraded && st.degraded.is ? st.degraded.reasons : [],
      });
    } catch (_) {}
  }
  if (domTimer) clearInterval(domTimer);
  _stopCredentialPoll();
  current.pendingCreds = null; // drop transient credentials with the session
  current.sharedFillHash = null;
  // 1.9 C7: closing the window keeps the run (nothing when it was saved, holds
  // nothing, or a wrong-artist pause stands).
  _finalHold(current);
  // Best-effort flush durable cookies before teardown so Apple's durable cookies
  // survive app restart. Does NOT convert session cookies to durable — only
  // persists what Apple already marked persistent. Re-login + 2FA are still
  // Apple-side for session cookies; the win is one-click autofill + only 2FA.
  try {
    const ses = session.fromPartition(current && current.partition ? current.partition : PARTITION_SHARED);
    if (ses && ses.cookies && typeof ses.cookies.flushStore === 'function') ses.cookies.flushStore().catch(() => {});
  } catch (_) {}
  run.close();
  if (typeof current.unleasedRelease === 'function') { try { current.unleasedRelease(); } catch (_) { /* counted once */ } }
  current = null;
  // WebContentsView pages outlive their window unless closed explicitly —
  // without this, a closed capture window keeps loading (and playing audio)
  // invisibly until the app quits.
  for (const view of [pageView, panelView]) {
    try {
      if (view && view.webContents && !view.webContents.isDestroyed()) view.webContents.close();
    } catch (_) {}
  }
  if (destroyWindow) {
    try { if (!win.isDestroyed()) win.destroy(); } catch (_) {}
  }
  _broadcastClosed(platform, runId, teamClosed);
  log.info(`[capture] closed ${platform} capture window (run ${runId})${_closeLog ? ` — ${_closeLog}` : ''}`);
}

/**
 * PLAN-TEAM-SYNC wiring: end a leased capture the normal way (an import in
 * flight lands, then the window closes and the lease is released). Resolves
 * at once when no leased capture is open. Used on sign-out / sync off.
 */
function endTeamCapture() {
  if (!current || !current.team) return Promise.resolve(false);
  return _endRun('released').then(() => true);
}

/** True while the open capture holds the team lease (a leased streaming run). */
function hasTeamRun() {
  return !!(current && current.team && !current.team.ending && _leaseMatches(current.team));
}

/** Close the capture window (if any). */
function closeCapture() {
  if (!current) return { ok: true };
  // U7: a leased capture closes after any import in flight lands (never mid-commit).
  if (current.team) { void _endRun('released'); return { ok: true }; }
  _teardown(true);
  return { ok: true };
}

/** Current status DTO (null when no window is open). */
function getCaptureStatus() {
  return _statusDto();
}

// ── 1.9 C7: held runs (renderer IPC capture:held:*) ─────────────────────────

/**
 * Every held run, newest first:
 *   [{ accountId, platform, localDay, updatedAt, save: { parts, total },
 *      canSave, canResume, open }]
 * save is the observer session's one count; canSave the Save button's rule;
 * canResume is true only when the run started today; open is true while the
 * capture window has that run.
 */
function listHeld() {
  const dir = _heldDir();
  if (!dir) return [];
  try {
    return heldRun.listHeld({ dir, now: _heldNow(), log, isSaved: _heldListSaved, isBusy: _saveInFlightFor })
      .map((h) => ({ ...h, open: _windowHas(h.accountId, h.platform) }));
  } catch (err) {
    log.warn('[capture] held runs could not be listed:', err && err.message);
    return [];
  }
}

/**
 * Save as is: import a held run with no window and no page (ruling R6: today's
 * preview and commit, no review step). Only a held run whose Save is on
 * (every required part present, R46); the same checks as a save from the
 * window (the reader's refusal, the removed-release guard, the scrape gate,
 * the empty-run and other-artist guards inside sync-import), plus the
 * wrong-artist check the window applies while capturing. On a team Mac the
 * import runs under the service's lease with no window (runUnderServiceLease,
 * the window-less twin of open + import). The file is removed only once the
 * import has committed cleanly; one held run is never saved twice. A commit
 * with errors keeps the file and answers { ok: true, savedWithErrors: true,
 * message } (R95c); on a pitch portal such a run is never saved again from
 * its file (E_HELD_SAVED_WITH_ERRORS, R95a).
 * @param {{ accountId: string, platform: string }} req
 */
async function saveHeldRun(req) {
  const accountId = req && req.accountId;
  const platform = req && req.platform;
  const dir = _heldDir();
  if (!dir || !heldRun.isHeldKey(accountId, platform)) return _heldRefusal('E_HELD_NONE');
  const k = _heldKey(accountId, platform);
  if (_saveInFlightFor(accountId, platform) || _windowHas(accountId, platform)) return _heldRefusal('E_HELD_BUSY');
  heldSaving.add(k);
  try {
    const r = heldRun.readHeld(accountId, platform, { dir, log });
    if (r.status === 'none' && r.unavailable) return _heldRefusal('E_HELD_BUSY', heldRun.unavailableRow(accountId, platform), HELD_WORDS.UNAVAILABLE);
    if (r.status === 'none') return _heldRefusal('E_HELD_NONE');
    if (r.status !== 'held') return _heldRefusal('E_HELD_MISMATCH', null, HELD_WORDS.SET_ASIDE);
    const h = r.held;
    const now = _heldNow();
    const service = teamCapture.leaseServiceFor(platform) || platform;
    const leased = _leaseRequiredFor(platform);
    const savedBefore = _heldSavedState(h);
    // R84: on a site whose ledger row lives outside the team partition that
    // holds its data (a fact about the site, lease or not), neither that row
    // nor the import's content-hash hit proves the run is saved: an "already
    // saved" answer keeps the file, imports nothing and says can't confirm.
    const outside = _ledgerOutsideLease(platform);
    const cantConfirm = () => {
      log.info(`[capture] held ${platform} run ${h.runId} looks saved here, but its ledger row is outside the team partition; the file is kept`);
      let summary = null;
      try { summary = _maybeSavedRow({ ...heldRun.summarizeHeld(h, _heldNow()), open: false }, _cantConfirmWords(platform)); } catch (_) { summary = null; }
      return _heldRefusal('E_HELD_CANT_CONFIRM', summary, _cantConfirmWords(platform));
    };
    // R95a: on those same sites a run saved with errors is never imported
    // again from its file (a second import records the same status changes
    // twice): the file is kept, nothing is imported, no lease is taken. When
    // the check cannot run, nothing is imported either.
    const savedWithErrors = () => {
      log.info(`[capture] held ${platform} run ${h.runId} was saved with errors; it is not saved again from its file, which is kept`);
      return _heldRefusal('E_HELD_SAVED_WITH_ERRORS', _savedWithErrorsRow(h));
    };
    const partialBefore = outside ? _heldPartialState(h) : 'no';
    if (partialBefore === 'yes') return savedWithErrors();
    if (partialBefore === 'unknown' && !leased) return _heldRefusal('E_HELD_SAVE_FAILED');
    if (!leased) {
      if (outside && savedBefore === 'yes') return cantConfirm();
      // R69: already saved (a clean ledger row of this run): no lease, no
      // publish, no row; the file goes.
      if (savedBefore === 'yes') {
        heldRun.removeHeld(accountId, platform, { dir, runId: h.runId, log });
        log.info(`[capture] held ${platform} run ${h.runId} was already saved; its file is removed`);
        return { ok: true, alreadyImported: true, imported: 0, updated: 0, skipped: 0, errors: [] };
      }
      if (savedBefore === 'unknown') return _heldRefusal('E_HELD_SAVE_FAILED');
    }
    // R70: a run whose times are out of range is not dated by them.
    if (heldRun.heldTimeProblem(h, now)) return _heldRefusal('E_HELD_BAD_TIME', { ...heldRun.summarizeHeld(h, now), open: false });
    let run;
    try { run = heldRun.restoreHeldRun(h, { clock: _heldNow }); } catch (_) {
      return _heldSetAside(dir, accountId, platform, 'could not be loaded');
    }
    // Dated as captured: the last change of the run, never past its own day.
    const asOf = _heldAsOf(h);
    // R75: where the team lease is needed and a clean local row matches, the
    // run may already be saved: the lease is taken whether or not the run is
    // complete, and the checks below run inside it, after the catch-up.
    const maybe = leased && savedBefore !== 'no';
    if (!maybe) {
      const refusal = _heldSaveRefusal(run, h, now, accountId, asOf);
      if (refusal) return refusal;
    }
    // R83 (N1): a throw inside the commit, whatever code it carries, is
    // answered E_HELD_SAVE_FAILED (the lease passes some codes through).
    let threw = false;
    const commit = async () => {
      try {
        if (leased) {
          // runUnderServiceLease calls this only inside lease.runCommit, which it
          // reaches only after `await cfg.catchUp(partition, lease)` resolved
          // (electron/team/service-lease-run.js:282-305); a refused catch-up
          // returns before. So here the database says what the team has.
          // R95a: asked again inside the lease, before anything is imported.
          if (outside) {
            const p = _heldPartialState(h);
            if (p === 'yes') return { heldOutcome: 'saved-with-errors' };
            if (p === 'unknown') return { heldOutcome: 'try-again' };
          }
          const s = _heldSavedState(h);
          if (s === 'unknown') return { heldOutcome: 'try-again' };
          if (s === 'yes') {
            if (outside) return { heldOutcome: 'cant-confirm' };
            // A lease with no catch-up wired cannot vouch for the local row.
            const cfg = teamCapture.teamConfig();
            if (_leaseHeldFor(service, accountId) && !(cfg && typeof cfg.catchUp === 'function')) return { heldOutcome: 'try-again' };
            return { heldOutcome: 'saved' };
          }
          if (maybe) {
            const refusal = _heldSaveRefusal(run, h, now, accountId, asOf);
            if (refusal) return { heldOutcome: 'refused', refusal };
          }
        }
        const v = await _importHeldRun(run, { asOf, service });
        // R80/R84: the import's own "already imported" (the ledger's content
        // hash) is no proof here either, lease or not; nothing was written.
        if (outside && v && v.ok === true && v.alreadyImported === true) return { heldOutcome: 'cant-confirm' };
        return v;
      } catch (err) {
        threw = true;
        throw err;
      }
    };
    const { runUnderServiceLease } = require('../team/service-lease-run');
    const extraScopes = leased ? _ledgerScopes(accountId, platform) : [];
    let out;
    try {
      out = await runUnderServiceLease({ service, accountId, label: 'save', commit, ...(extraScopes.length ? { extraScopes } : {}) });
    } catch (err) {
      // R78: the import itself threw (the database, the environment): the
      // file is kept; plain words, never the exception's text.
      log.error('[capture] held run save failed:', err && err.message);
      return _heldRefusal('E_HELD_SAVE_FAILED');
    }
    if (!out || out.ok !== true) {
      if (threw || (out && out.code === 'E_LEASE_COMMIT_FAILED')) {
        log.error('[capture] held run save failed under the lease:', out && (out.code || out.error));
        return _heldRefusal('E_HELD_SAVE_FAILED');
      }
      return { ok: false, code: (out && out.code) || 'E_LEASE_OFFLINE', error: (out && out.error) || 'The save did not run.', ...(out && out.holder ? { holder: out.holder } : {}) };
    }
    const shared = out.team ? { shared: out.shared === true } : {};
    const value = out.value;
    if (value && value.heldOutcome === 'cant-confirm') return cantConfirm();
    if (value && value.heldOutcome === 'saved-with-errors') return savedWithErrors();
    if (value && value.heldOutcome === 'saved') {
      heldRun.removeHeld(accountId, platform, { dir, runId: h.runId, log });
      log.info(`[capture] held ${platform} run ${h.runId} was already saved${out.team ? ' (the team has it)' : ''}; its file is removed`);
      return { ok: true, alreadyImported: true, imported: 0, updated: 0, skipped: 0, errors: [], ...shared };
    }
    if (value && value.heldOutcome === 'refused') return value.refusal;
    if (value && value.heldOutcome === 'try-again') return _heldRefusal('E_HELD_SAVE_FAILED');
    if (value && value.heldUnloadable) return _heldSetAside(dir, accountId, platform, 'its payload could not be built');
    // R87: the preview or the commit answered ok: false (a database fault, an
    // expired token): plain words, no errors, no counts, no database text;
    // the file is kept. Leased or not.
    if (value && value.heldImportFailed) {
      log.error('[capture] held run save failed in the import:', value.detail || 'unknown');
      return _heldRefusal('E_HELD_SAVE_FAILED');
    }
    // A refusal before the import (the reader, a removed release, the scrape
    // gate, the wrong artist): its own code and plain words only.
    if (!value || value.ok !== true) {
      return { ok: false, ...(value && value.code ? { code: value.code } : {}), error: (value && value.error) || HELD_WORDS.E_HELD_SAVE_FAILED };
    }
    if (_committedClean(value)) {
      heldRun.removeHeld(accountId, platform, { dir, runId: h.runId, log });
      log.info(`[capture] held ${platform} run ${h.runId} saved (captured ${heldRun.heldDayOf(h)})${out.team ? ' under the team lease' : ''}`);
      return { ...value, ...shared };
    }
    // R69: a partial import (errors; file_hash NULL) is not a save: the file
    // stays. R95c: the answer says so in plain words; the import's errors
    // (they can hold database text) go to the log only, never to the answer,
    // and no counts. On a portal the run is then listed saved with errors.
    log.warn(`[capture] held ${platform} run ${h.runId} saved with errors (captured ${heldRun.heldDayOf(h)})${out.team ? ' under the team lease' : ''}; it stays held:`, (value.errors && value.errors[0]) || 'unknown');
    return { ok: true, savedWithErrors: true, message: HELD_WORDS.SAVED_WITH_ERRORS, ...shared };
  } finally {
    heldSaving.delete(k);
  }
}

/** The checks a held save makes before it imports: complete (R46), and this artist's pages. */
function _heldSaveRefusal(run, h, now, accountId, asOf) {
  if (!run.getStatus().canSave) {
    const summary = { ...heldRun.summarizeHeld(h, now), open: false };
    return _heldRefusal('E_HELD_NOT_COMPLETE', summary, summary.canResume ? null : HELD_WORDS.E_HELD_NOT_COMPLETE_OTHER_DAY);
  }
  // The wrong-artist check: the artist the run's pages showed must be this one.
  return _heldArtistRefusal(run, accountId, asOf, 'saved');
}

/** True when the team lease this Mac holds is this service's, for this artist. */
function _leaseHeldFor(service, accountId) {
  try {
    const lease = _teamLease();
    const cur = lease && typeof lease.current === 'function' ? lease.current() : null;
    return !!(cur && cur.service === service && String(cur.accountId) === String(accountId));
  } catch (_) { return false; }
}

/**
 * The window-free twin of _importLocal for a held run: the same refusal, the
 * same scrape gate, the same preview and commit under the releases lock. It
 * touches no window state.
 */
/** R72: a held run whose payload cannot be built (set aside by saveHeldRun). */
function _heldUnloadable(err) {
  log.warn('[capture] a held run\'s payload could not be built:', (err && err.message) || 'unknown');
  return { ok: false, heldUnloadable: true };
}

async function _importHeldRun(run, { asOf, service }) {
  const refusal = _importRefusal(run, { leaseHeld: _leaseHeldFor(service, run.accountId) });
  if (refusal) return refusal;
  // R72/R78: a held state whose payload cannot be built is the file's own
  // damage (buildPayload is a pure function of the file), said with the
  // set-aside words, never the exception's text; the caller sets it aside.
  let payload;
  try { payload = run.buildPayload({ asOf }); } catch (err) { return _heldUnloadable(err); }
  if (!payload) return { ok: false, error: 'Nothing captured yet' };
  const scrapeGate = require('../scrape-gate');
  if (scrapeGate.isDestructivePending(run.accountId)) {
    return { ok: false, error: 'A data operation is in progress for this artist — try the save again in a moment.' };
  }
  scrapeGate.beginScrape(run.accountId);
  try {
    const { buildSyncPreview, commitSyncImport } = require('../sync-import');
    const { withLock, LOCK_RELEASES } = require('../shared/locks');
    // R78: a throw here comes from the database or the environment, not the
    // file: it propagates (the file is kept; the held save says try again).
    const preview = buildSyncPreview(run.accountId, payload);
    // The preview's wrong-artist answer is a refusal in plain words (it names
    // the artists); any other preview error is a failed import (R87).
    if (preview.error && preview.attributionMismatch) return { ok: false, error: preview.error };
    if (preview.error) return { ok: false, heldImportFailed: true, detail: String(preview.error) };
    if (!preview.token) return { ok: true, alreadyImported: true, imported: 0, updated: 0, skipped: 0, errors: [] };
    // R61: the columns that mean "when the capture ran" take the capture instant.
    const result = await withLock(LOCK_RELEASES(run.accountId), () => commitSyncImport(run.accountId, preview.token, { capturedAt: asOf }));
    // R87: a commit that answered ok: false is a failed import; its errors
    // (database text) go to the log only, never to the answer.
    if (!result || result.ok !== true) {
      return { ok: false, heldImportFailed: true, detail: (result && ((result.errors && result.errors[0]) || result.error)) || 'no result' };
    }
    return result;
  } finally {
    scrapeGate.endScrape(run.accountId);
  }
}

/** Discard a held run: removes this artist and site's file, nothing else. */
function discardHeld(req) {
  const accountId = req && req.accountId;
  const platform = req && req.platform;
  const dir = _heldDir();
  if (!dir || !heldRun.isHeldKey(accountId, platform)) return _heldRefusal('E_HELD_NONE');
  if (_saveInFlightFor(accountId, platform) || _windowHas(accountId, platform)) return _heldRefusal('E_HELD_BUSY');
  const removed = heldRun.removeHeld(accountId, platform, { dir, log });
  if (removed) log.info(`[capture] held ${platform} run discarded`);
  return { ok: true, removed };
}

module.exports = {
  openCapture,
  closeCapture,
  endTeamCapture,
  hasTeamRun,
  importCurrentRun,
  getCaptureStatus,
  // 1.9 C7: held runs.
  listHeld,
  saveHeldRun,
  discardHeld,
  HELD_WORDS,
  PANEL,
  OVERLAY,
  // U7: the team capture lock seam (flag default OFF).
  configureTeamCapture: teamCapture.configureTeamCapture,
  // test hooks
  _endRun,
  _overlayKeepGoing,
  _overlaySubmit,
  _teamActivity,
  _isCurrentPanelSender,
  resolvePartition,
  _sanitizePartitionSegment,
  PARTITION_SHARED,
  _resolveTargetArtist,
  _checkIdentityBackstop,
  _isAuthFrameHost,
  _pageToken,
  _guardCaptureNavigation,
  PANEL_WIDTH,
  _importRefusal,
  _setCurrentForTests: (c) => { current = c; },
  _currentForTests: () => current,
  _setHeldClockForTests: (fn) => { heldClock = typeof fn === 'function' ? fn : null; },
  _ledgerScopesForTests: (accountId, platform) => _ledgerScopes(accountId, platform),
  _flushHeldForTests: () => {
    const c = current;
    if (!c) return false;
    _clearHeldTimer(c);
    if (!c.heldDirty) return false;
    c.heldDirty = false;
    return _writeHeld(c);
  },
};
