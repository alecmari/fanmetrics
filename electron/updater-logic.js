'use strict';
// Pure updater decision kernels extracted from electron/main.js.
// No electron imports — safe to require from plain-node test runners.
//
// SCOPE NOTE (S-01 / P0-03): everything in this file governs the *install*
// decision — which local file may be swapped over the running bundle and under
// what proof. It says nothing about where that file came from. The feed origin
// and the credential model are a separate, still-open problem (P0-04); no
// function here licenses any claim about the provenance of an update.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function isSignedBuild(info)      { return info.signed === true; }
function isNotarizedBuild(info)   { return info.notarized === true; }
function isPrivateFeedBuild(info) { return info.privateFeed === true; }

function shouldUseAutoUpdater(info) {
  return isSignedBuild(info) || isPrivateFeedBuild(info);
}

// Returns 'signed-auto' | 'private-auto-manual' | 'unsigned-manual'.
// signed wins over privateFeed — preserve this ordering.
//
// Windows (win32): electron-updater's NSIS route (latest.yml + quitAndInstall)
// works for unsigned installers, and the macOS manual swap (ditto/bash/.app)
// cannot run there, so any auto-updater build on win32 uses the 'signed-auto'
// (quitAndInstall) route. `platform` defaults to process.platform; darwin and
// every other platform keep the original behaviour exactly.
function defaultUpdaterMode(info, platform) {
  const plat = platform === undefined ? process.platform : platform;
  if (isSignedBuild(info))      return 'signed-auto';
  if (isPrivateFeedBuild(info)) return plat === 'win32' ? 'signed-auto' : 'private-auto-manual';
  return 'unsigned-manual';
}

// ── Update-check 404 classification (perf 3.6a) ─────────────────────────────
// electron-updater's HttpError (builder-util-runtime/out/httpExecutor.js)
// bakes the full response headers/cookies into `.message`/`.stack` for EVERY
// http error, and for a 404 from the releases feed it ALSO appends a fixed
// "double check your authentication token" line — the expected outcome when
// the app is already current (no release published above it) or the feed is
// a private/unconfigured GitHub repo, not a real failure. That fingerprint
// text is unique to that 404 branch, so it doubles as a reliable classifier
// even after electron-updater's own internal `AppUpdater` constructor
// listener (`this.on('error', (error) => this._logger.error(...))`) has
// already flattened the Error into a plain log string — which is the source
// of the noisy header dumps, not any call site in this repo.
const NO_UPDATE_FEED_404_FINGERPRINT = 'Please double check that your authentication token is correct';

// D2 (perf 1.5.2 review): the generic `Please double check...` fingerprint
// above is written by httpExecutor.js's response.statusCode === 404 branch
// for EVERY 404 that library returns — not just the releases-feed check. A
// missing release asset or a missing .blockmap during download hits the
// exact same branch and message shape, and GitHub's asset/blockmap URLs are
// unambiguously distinguishable from the feed-check URL by path shape:
// `.../releases/download/<tag>/<file>` vs. `.../releases/latest` or
// `releases.atom`. So a 404 whose message names a download URL is NEVER the
// "app is current or feed is private" case, regardless of the fingerprint
// text or structured statusCode/code — it is an unexpected missing artifact
// and must stay loud (logged at error).
const ASSET_DOWNLOAD_URL_FINGERPRINT = /\/releases\/download\//i;

// Accepts either the raw Error/HttpError instance (checked first via its
// structured .statusCode/.code) or an already-stringified log message
// (checked via the fingerprint text) so the same kernel classifies both the
// autoUpdater 'error' event and the wrapped logger's .error(...) calls.
function isNoUpdateFeed404(input) {
  if (input == null) return false;
  if (typeof input === 'object') {
    const text = String(input.stack || input.message || '');
    if (ASSET_DOWNLOAD_URL_FINGERPRINT.test(text)) return false;
    if (input.statusCode === 404) return true;
    if (input.code === 'HTTP_ERROR_404') return true;
    return text.includes(NO_UPDATE_FEED_404_FINGERPRINT);
  }
  const text = String(input);
  if (ASSET_DOWNLOAD_URL_FINGERPRINT.test(text)) return false;
  return text.includes(NO_UPDATE_FEED_404_FINGERPRINT);
}

// The one line that replaces the header/cookie dump for the expected case.
const NO_UPDATE_FEED_QUIET_MESSAGE =
  'update check: no update feed available (404) — app is current or feed is private';

// D1 (perf 1.5.2 review, privacy): every genuinely unexpected updater error
// still needs its message to CROSS the IPC boundary to the renderer (via
// checkNow's typed result and main.js's sendUpdaterStatus), unlike the
// LOG line above which classifyUpdaterError already keeps out of the log
// entirely on the quiet path. `err.message` on an electron-updater HttpError
// bakes in the full response headers — including any Set-Cookie — for every
// http error (see createHttpError in builder-util-runtime/out/httpExecutor.js:
// `... + "\nHeaders: " + safeStringifyJson(response.headers)`), so it must
// never be forwarded verbatim to a renderer-facing payload. This strips
// everything from the header dump onward (matched case-insensitively, since
// the exact casing is an upstream library detail we do not control) and then
// takes only the first remaining line, so a multi-line stack trace or
// description block cannot smuggle header/cookie text past the cut point
// either.
function sanitizeUpdaterErrorMessage(raw) {
  const s = typeof raw === 'string' ? raw : String(raw == null ? '' : raw);
  const headerIdx = s.search(/headers:/i);
  const cookieIdx = s.search(/set-cookie/i);
  let cut = s.length;
  if (headerIdx !== -1) cut = Math.min(cut, headerIdx);
  if (cookieIdx !== -1) cut = Math.min(cut, cookieIdx);
  return s.slice(0, cut).split(/\r?\n/)[0].trim();
}

// classifyUpdaterError — single seam for "what should this updater error log
// as". A genuinely unexpected error passes through unchanged (level 'error',
// full detail); the expected 404 collapses to the quiet info line.
function classifyUpdaterError(err) {
  if (isNoUpdateFeed404(err)) {
    return { quiet: true, level: 'info', message: NO_UPDATE_FEED_QUIET_MESSAGE };
  }
  const detail = err && (err.message || err.stack) ? (err.message || err.stack) : String(err);
  return { quiet: false, level: 'error', message: `Auto-updater error: ${detail}` };
}

// Priority/trim kernel only. Owner/repo resolution, memoization, and
// secret-store access remain in main.js::getPrivateFeedAuth.
function resolveUpdateToken({ envToken, storedToken }) {
  const e = typeof envToken   === 'string' ? envToken.trim()   : '';
  if (e) return e;
  const s = typeof storedToken === 'string' ? storedToken.trim() : '';
  if (s) return s;
  return null;
}

// ── Updates-disabled mode (internal / source-run builds) ────────────────────
//
// Stage 1.1. Internal users run the app from a source checkout with `npm start`,
// which executes the real updater path against the live GitHub feed. That is not
// acceptable for a machine that is not meant to receive releases, so there is one
// explicit switch that turns the whole mechanism off.
//
// Two rules this must obey, and both are the reason it is a PURE function here
// rather than a check scattered through main.js:
//
//  1. It is authoritative BEFORE anything else — feed configuration, timers,
//     manual checks, download, and install all consult it first. A guard placed
//     after the feed is configured still leaks a network request.
//  2. It never launders an unrelated failure into "disabled". Disabled is only
//     ever the result of the flag being explicitly set. A missing token, an
//     unreachable feed, or a codesign failure must keep reporting themselves —
//     silently reclassifying them as "updates are off" would hide real breakage
//     behind an intended state.
const DISABLE_UPDATES_ENV = 'SA_DISABLE_UPDATES';

// The one stable identifier every disabled refusal carries, all the way out to
// the renderer. The settings screen keys its honest "updates are off" copy off
// this exact string rather than off a message it has to pattern-match.
const UPDATES_DISABLED_CODE = 'UPDATES_DISABLED';
const UPDATES_DISABLED_MESSAGE = 'Updates are turned off for this installation.';

// The value vocabulary, stated once and reported verbatim in the warning below.
//
// SEMANTICS. The variable names the SWITCH, and the value says which way the
// switch is thrown, so `SA_DISABLE_UPDATES=disabled` means "updates: disabled"
// and `=enabled` means "updates: enabled". An earlier revision had these exactly
// backwards — `disabled` left updates ON and `enabled` turned them OFF — which
// is the worst possible shape for a safety switch: it reads as set and behaves
// as unset.
const DISABLE_TOKENS = Object.freeze(['1', 'true', 'yes', 'on', 'disable', 'disabled']);
const KEEP_TOKENS    = Object.freeze(['0', 'false', 'no', 'off', 'enable', 'enabled', '']);

// Sets are built once; the classifier below reads them and nothing else.
const _DISABLE_SET = new Set(DISABLE_TOKENS);
const _KEEP_SET    = new Set(KEEP_TOKENS);

// Why the classification is TYPED and lives in exactly one function:
//
//  1. It is authoritative BEFORE anything else — feed configuration, timers,
//     manual checks, download, and install all consult it first. A guard placed
//     after the feed is configured still leaks a network request.
//  2. Nothing but this flag can ever produce `disabled: true`. A missing token,
//     an unreachable feed, or a codesign refusal must keep reporting itself.
//     Silently reclassifying one of those as "updates are off" would hide real
//     breakage behind an intended state. That property is only worth anything
//     if the call sites cannot re-derive the boolean, so there is ONE producer
//     and every gate consumes its `disabled` field untouched — no `||`, no
//     `&&`, no `??`. tests/updater-disabled-mode.test.js enforces that shape
//     against both this file and electron/main.js.
//
// `reason` distinguishes the four inputs so a log line can say WHY, and the
// object is frozen so a consumer cannot flip the decision after the fact.
const _DECISION_UNSET = Object.freeze({
  disabled: false, code: null, state: 'enabled', message: null,
  via: DISABLE_UPDATES_ENV, reason: 'unset', value: null, warning: null,
});

function _unrecognisedWarning(raw) {
  return `${DISABLE_UPDATES_ENV}=${JSON.stringify(raw)} is not a recognised value. `
    + `Values that turn updates OFF: ${DISABLE_TOKENS.join(', ')}. `
    + `Values that leave updates ON: ${KEEP_TOKENS.filter(Boolean).join(', ')}, the empty string, or unset. `
    + 'Updates are LEFT ON for this run.';
}

/**
 * The single typed decision. Every gate in this file and every consumption
 * point in electron/main.js goes through here.
 *
 * An unrecognised value is never silent: it warns loudly, names the accepted
 * values, and resolves toward NOT disabled — noticing that updates still run is
 * recoverable; silently disabling them on a machine that should receive
 * releases is not.
 *
 * @param {object} [env]     environment to read (defaults to process.env)
 * @param {function} [onWarn] sink for the unrecognised-value warning
 * @returns {{disabled: boolean, code: string|null, state: string,
 *            message: string|null, via: string, reason: string,
 *            value: string|null, warning: string|null}}
 */
function updaterDisabledDecision(env = process.env, onWarn = null) {
  const raw = env ? env[DISABLE_UPDATES_ENV] : undefined;
  if (typeof raw !== 'string') return _DECISION_UNSET;
  const token = raw.trim().toLowerCase();
  if (_DISABLE_SET.has(token)) {
    return Object.freeze({
      disabled: true, code: UPDATES_DISABLED_CODE, state: 'disabled',
      message: UPDATES_DISABLED_MESSAGE, via: DISABLE_UPDATES_ENV,
      reason: 'disable-token', value: token, warning: null,
    });
  }
  if (_KEEP_SET.has(token)) {
    return Object.freeze({
      disabled: false, code: null, state: 'enabled', message: null,
      via: DISABLE_UPDATES_ENV, reason: 'keep-token', value: token, warning: null,
    });
  }
  const warning = _unrecognisedWarning(raw);
  const sink = typeof onWarn === 'function' ? onWarn : _defaultWarn;
  sink(warning);
  return Object.freeze({
    disabled: false, code: null, state: 'enabled', message: null,
    via: DISABLE_UPDATES_ENV, reason: 'unrecognised-token', value: token, warning,
  });
}

function _defaultWarn(text) {
  // eslint-disable-next-line no-console
  if (typeof console !== 'undefined' && console.warn) console.warn(`[updater] ${text}`);
}

/**
 * Is the updater switched off for this process?
 *
 * A thin read of the one decision — kept because "is it off" is what most
 * callers want, not because it is a second source of truth.
 *
 * @param {object} [env]  environment to read (defaults to process.env)
 * @returns {boolean}
 */
function updatesDisabled(env = process.env) {
  return updaterDisabledDecision(env).disabled;
}

/**
 * The honest status to report through the existing updater status surfaces when
 * the mechanism is off. Distinct from 'error' and from 'not-available': nothing
 * failed and nothing was checked.
 *
 * @param {object} [env]
 * @returns {{ disabled: boolean, code: string|null, state: string, message: string, via: string, reason: string }}
 */
function updatesDisabledStatus(env = process.env) {
  const decision = updaterDisabledDecision(env);
  return {
    disabled: decision.disabled,
    code: decision.disabled ? UPDATES_DISABLED_CODE : null,
    state: 'disabled',
    message: UPDATES_DISABLED_MESSAGE,
    via: DISABLE_UPDATES_ENV,
    reason: decision.reason,
  };
}

// ── The gated updater entry points ──────────────────────────────────────────
//
// EVERY call into electron-updater that reaches the network or the installer,
// and every timer that would later make one, lives in this factory — behind the
// gate, in a file a plain-node test runner can require. electron/main.js holds
// no `autoUpdater.checkForUpdates|checkForUpdatesAndNotify|downloadUpdate|
// quitAndInstall|setFeedURL` call of its own and arms no updater timer of its
// own; it constructs this object with the real autoUpdater and delegates.
//
// That placement is the whole point. The previous revision kept the guards in
// main.js, which cannot be required outside Electron, so the tests could only
// grep for the guard TEXT — and deleting every early return while leaving the
// text in place kept the suite green. Here a test passes a stub autoUpdater
// that throws on contact and executes the real gate.
//
// Every gate below opens with the identical two lines:
//
//     const decision = gate();
//     if (decision.disabled) { …; return …; }
//
// and the test enforces that exact form, with the early return preceding the
// trigger. A gate that OR-ed anything into the boolean, or that returned after
// the trigger, is a test failure rather than a review question.

const _SILENT_LOG = Object.freeze({ info() {}, warn() {}, error() {} });

function createUpdaterEntryPoints(options = {}) {
  const {
    autoUpdater = null,
    env = process.env,
    log = _SILENT_LOG,
    setTimeoutFn = setTimeout,
    setIntervalFn = setInterval,
    onWarn = null,
  } = options;

  // THE ONE DECISION, read fresh each time so a long-lived process cannot cache
  // a stale answer, and read from nothing but the environment.
  function gate() {
    return updaterDisabledDecision(env, onWarn);
  }

  // Entry point 1 — the mechanism itself. Returns the refusal main.js reports
  // to the renderer, so the UI shows "off" rather than a stale idle state.
  function beginMechanism(label) {
    const decision = gate();
    if (decision.disabled) {
      log.info(`Updater: ${label || 'update mechanism'} DISABLED via ${decision.via} — no feed, no timers, no checks.`);
      return {
        ok: false, skipped: true, code: decision.code,
        state: decision.state, message: decision.message, via: decision.via,
      };
    }
    return { ok: true, skipped: false, code: null, state: 'enabled', message: null, via: decision.via };
  }

  // Entry point 2 — feed configuration. A configured feed is already a
  // credentialled network target, so it is gated in its own right.
  function configureFeed(feedOptions) {
    const decision = gate();
    if (decision.disabled) {
      log.info(`Updater: feed configuration suppressed — ${decision.message}`);
      return { ok: false, skipped: true, code: decision.code };
    }
    autoUpdater.setFeedURL(feedOptions);
    return { ok: true, skipped: false, code: null };
  }

  // Entry point 3 — polling. An armed timer is a deferred network request, so
  // arming is what gets refused; there is no "armed but inert" state.
  function armPolling(spec) {
    const decision = gate();
    if (decision.disabled) {
      log.info(`Updater: ${(spec && spec.label) || 'update'} polling not armed — ${decision.message}`);
      return { ok: false, skipped: true, code: decision.code, initial: null, repeat: null };
    }
    const initial = setTimeoutFn(spec.run, spec.initialMs);
    const repeat = setIntervalFn(spec.run, spec.intervalMs);
    return { ok: true, skipped: false, code: null, initial, repeat };
  }

  // Entry point 4 — the manual "check now" path, also reached from the token
  // save/clear invalidation. Resolves to a TYPED result so the renderer can say
  // what actually happened: a bare resolved promise let the settings screen
  // report "Update check complete" for a check that never ran.
  function checkNow(spec) {
    const decision = gate();
    if (decision.disabled) {
      log.info(`Updater: check suppressed — ${decision.message}`);
      return Promise.resolve({
        ok: false, skipped: true, checked: false, code: decision.code,
        state: decision.state, message: decision.message, via: decision.via,
      });
    }
    const mode = spec && spec.mode ? spec.mode : null;
    if (mode !== 'signed-auto' && mode !== 'private-auto-manual') {
      return Promise.resolve({
        ok: true, skipped: false, checked: false, code: 'NO_AUTOMATIC_CHECK',
        state: 'idle', mode,
        message: 'This build has no automatic update feed, so nothing was checked.',
      });
    }
    return Promise.resolve()
      .then(() => autoUpdater.checkForUpdates())
      .then((res) => ({
        ok: true, skipped: false, checked: true, code: null, state: 'checked', mode,
        version: (res && res.updateInfo && res.updateInfo.version) || null,
      }))
      .catch((e) => {
        const detail = e && e.message ? e.message : String(e);
        // Same classification as the two log sites in main.js
        // (autoUpdater.logger.error and the autoUpdater 'error' handler) — this
        // is a THIRD site that reaches `e` directly, so it must not be a raw
        // log.error(detail) call: `detail` is HttpError#message, which bakes in
        // the full response headers/set-cookie dump for every http error (see
        // NO_UPDATE_FEED_404_FINGERPRINT above). Left unclassified, this was
        // the one call site that kept writing that dump to main.log even after
        // the logger wrapper and the 'error' handler were quieted, because
        // `checkForUpdates()` re-throws the same error this promise chain
        // catches (electron-updater/out/AppUpdater.js checkForUpdates()).
        //
        // The expected-404 case is deliberately NOT logged again here: by the
        // time this .catch runs, checkForUpdates() has already synchronously
        // emitted 'error' once, which the logger wrapper (or, on quiet paths,
        // nothing else — see main.js) already reported as the single quiet
        // line. Logging it again here would reintroduce the double-log this
        // same campaign fixes in main.js. A genuinely unexpected error is
        // unaffected: it still logs here in full, exactly as before this fix.
        const classified = classifyUpdaterError(e);
        if (!classified.quiet) {
          log.error('Update check failed:', detail);
        }
        // D1: this `message` crosses IPC unchanged (see the doc comment on
        // triggerUpdateCheck in main.js) — it must never carry `detail`
        // (raw HttpError#message) verbatim, quiet or not. Quiet path: the
        // classifier's own header-free line. Otherwise: the same sanitizer
        // that strips the header/cookie dump before anything reaches the
        // renderer.
        return {
          ok: false, skipped: false, checked: true, code: 'UPDATE_CHECK_FAILED',
          state: 'error', mode,
          message: classified.quiet ? classified.message : sanitizeUpdaterErrorMessage(detail),
        };
      });
  }

  // Entry point 5 — the explicit download.
  //
  // GROUND TRUTH, recorded here so this function is never read as evidence that
  // a manual download path ships. It does not. As of this revision:
  //
  //   • `grep -n downloadUpdate electron/main.js electron/updater-logic.js`
  //     returned comment lines only — there was no executed call site anywhere.
  //   • main.js sets `autoUpdater.autoDownload = true`, and electron-updater
  //     6.8.3 starts the download itself from inside the check
  //     (node_modules/electron-updater/out/AppUpdater.js:422 —
  //     `downloadPromise: this.autoDownload ? this.downloadUpdate(...) : null`).
  //     That download is already gated, because the only way to reach it is
  //     checkNow, which refuses before calling checkForUpdates.
  //
  // So this closes the CLASS rather than an instance. The previous revision left
  // `downloadUpdate` named in a comment and in a scan's trigger list with no
  // executed control behind it, which meant the one arm nobody could prove was
  // the one arm nobody could see. If autoDownload is ever turned off, or a
  // "download now" control is ever added, THIS is the sanctioned place to call
  // it — behind the same gate, with both arms executed by
  // tests/updater-disabled-mode.test.js. main.js still holds no downloadUpdate
  // call of its own, and §4's member scan is what keeps that true.
  function downloadNow() {
    const decision = gate();
    if (decision.disabled) {
      log.info(`Updater: download suppressed — ${decision.message}`);
      return Promise.resolve({
        ok: false, skipped: true, downloaded: false, code: decision.code,
        state: decision.state, message: decision.message, via: decision.via,
      });
    }
    return Promise.resolve()
      .then(() => autoUpdater.downloadUpdate())
      .then((files) => ({
        ok: true, skipped: false, downloaded: true, code: null, state: 'downloaded',
        files: Array.isArray(files) ? files : null,
      }))
      .catch((e) => {
        // Same anti-laundering rule as checkNow: a failed download reports as a
        // failure. It never borrows the disabled code, because "updates are off"
        // is only ever what the flag says.
        const detail = e && e.message ? e.message : String(e);
        log.error('Update download failed:', detail);
        return {
          ok: false, skipped: false, downloaded: false, code: 'UPDATE_DOWNLOAD_FAILED',
          state: 'error', message: detail,
        };
      });
  }

  // Entry point 6 — install. Refuses on its own rather than trusting that the
  // earlier gates held, because this is the irreversible step: it replaces the
  // running app bundle. Returns null when there is nothing to refuse.
  function refuseInstallIfDisabled() {
    const decision = gate();
    if (decision.disabled) {
      log.info(`Updater: install refused — ${decision.message}`);
      return {
        ok: false, skipped: true, code: decision.code,
        error: decision.message, state: decision.state, via: decision.via,
      };
    }
    return null;
  }

  // Entry point 7 — the before-quit hand-off to Squirrel.Mac. Reachable without
  // passing through installUpdateNow at all (any quit after a download lands
  // here), which is exactly how it stayed ungated in the previous revision.
  function installOnQuit(spec) {
    const decision = gate();
    if (decision.disabled) {
      log.info(`Updater: quit-install refused — ${decision.message}`);
      return { installed: false, skipped: true, code: decision.code };
    }
    const s = spec || {};
    if (!s.updateDownloaded) return { installed: false, skipped: false, code: 'NO_DOWNLOADED_UPDATE' };
    if (s.mode !== 'signed-auto') return { installed: false, skipped: false, code: 'ROUTE_NOT_SQUIRREL' };
    if (s.pendingQuitInstall) return { installed: false, skipped: false, code: 'ALREADY_SCHEDULED' };
    autoUpdater.quitAndInstall(false, true);
    return { installed: true, skipped: false, code: null };
  }

  // Read-only view for the status snapshot. Same decision, no side effects.
  function status() {
    return updatesDisabledStatus(env);
  }

  return {
    gate,
    beginMechanism,
    configureFeed,
    armPolling,
    checkNow,
    downloadNow,
    refuseInstallIfDisabled,
    installOnQuit,
    status,
  };
}

function computeSha512File(filePath) {
  const hash = crypto.createHash('sha512');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('base64');
}

// Returns the absolute path of the newest-by-mtimeMs .zip in dir, or null.
// Stat failure for any individual file gives it mtime 0 (sorted last).
//
// This is a DEV-ONLY discovery helper. It has no provenance value: every
// directory it is ever pointed at is user-writable. resolveInstallZip refuses
// to call it in a packaged app — see the guard there.
function selectNewestZip(dir) {
  let files;
  try { files = fs.readdirSync(dir).filter(f => f.endsWith('.zip')); }
  catch (_) { return null; }
  if (files.length === 0) return null;
  const withMtime = files.map(f => {
    const fp = path.join(dir, f);
    try { return { fp, mtime: fs.statSync(fp).mtimeMs }; }
    catch (_) { return { fp, mtime: 0 }; }
  });
  withMtime.sort((a, b) => b.mtime - a.mtime);
  return withMtime[0].fp;
}

// ── Install-gate abort codes ────────────────────────────────────────────────
// Every refusal below carries one of these. They are stable identifiers: the
// renderer surfaces `error`, the log records `code`.

const ABORT_CODES = {
  UNSUPPORTED_PLATFORM:   'UNSUPPORTED_PLATFORM',
  NO_VERIFIED_SOURCE:     'NO_VERIFIED_SOURCE',
  CACHE_SCAN_EMPTY:       'CACHE_SCAN_EMPTY',
  METADATA_MISSING:       'METADATA_MISSING',
  METADATA_UNREADABLE:    'METADATA_UNREADABLE',
  METADATA_MALFORMED:     'METADATA_MALFORMED',
  METADATA_NO_ENTRY:      'METADATA_NO_ENTRY',
  METADATA_FEED_MISMATCH: 'METADATA_FEED_MISMATCH',
  SHA512_MISMATCH:        'SHA512_MISMATCH',
  HASH_UNREADABLE:        'HASH_UNREADABLE',
  NO_EXPECTED_SIGNER:     'NO_EXPECTED_SIGNER',
  EXTRACT_FAILED:         'EXTRACT_FAILED',
  NO_APP_BUNDLE:          'NO_APP_BUNDLE',
  CODESIGN_UNAVAILABLE:   'CODESIGN_UNAVAILABLE',
  CODESIGN_VERIFY_FAILED: 'CODESIGN_VERIFY_FAILED',
  SIGNER_MISMATCH:        'SIGNER_MISMATCH',
};

// Actionable, user-facing text per abort code. Deliberately never asserts that
// any update is safe, verified or trusted — a refusal only reports that this
// install path declined to act.
const ABORT_MESSAGES = {
  UNSUPPORTED_PLATFORM:
    'In-app install is only implemented for macOS in this build. Download the latest build from the releases page and install it yourself.',
  NO_VERIFIED_SOURCE:
    'No update file from a completed download is available, so nothing was installed. Re-run the update check, let the download finish, then try again.',
  CACHE_SCAN_EMPTY:
    'The developer cache-scan escape hatch is enabled but found no .zip in the updater cache directories. Nothing was installed.',
  METADATA_MISSING:
    'The update metadata file (latest-mac.yml) is not present next to the downloaded file, so the download could not be checked against a published hash. Nothing was installed. Download the latest build from the releases page and install it yourself.',
  METADATA_UNREADABLE:
    'The update metadata file (latest-mac.yml) could not be read. Nothing was installed. Download the latest build from the releases page and install it yourself.',
  METADATA_MALFORMED:
    'The update metadata file (latest-mac.yml) is malformed or carries no usable SHA-512 entry. Nothing was installed. Download the latest build from the releases page and install it yourself.',
  METADATA_NO_ENTRY:
    'The update metadata file (latest-mac.yml) contains no SHA-512 entry for the downloaded file. Nothing was installed. Download the latest build from the releases page and install it yourself.',
  METADATA_FEED_MISMATCH:
    'The local update metadata disagrees with the hash the update feed reported for this download. Nothing was installed. Download the latest build from the releases page and install it yourself.',
  SHA512_MISMATCH:
    'The downloaded update file does not match the SHA-512 in its metadata. Nothing was installed. Download the latest build from the releases page and install it yourself.',
  HASH_UNREADABLE:
    'The downloaded update file could not be read to compute its SHA-512. Nothing was installed.',
  NO_EXPECTED_SIGNER:
    'This build cannot determine which Developer ID Team the update is required to be signed by, so the bundle swap was refused. Nothing was installed. Download the latest build from the releases page and install it yourself.',
  EXTRACT_FAILED:
    'The update archive could not be expanded. Nothing was installed.',
  NO_APP_BUNDLE:
    'The update archive contains no .app bundle. Nothing was installed.',
  CODESIGN_UNAVAILABLE:
    'The macOS codesign tool could not be run, so the update bundle could not be checked. Nothing was installed.',
  CODESIGN_VERIFY_FAILED:
    'The update bundle failed codesign --verify --deep --strict. Nothing was installed. Download the latest build from the releases page and install it yourself.',
  SIGNER_MISMATCH:
    'The update bundle is not signed by the Developer ID Team this build requires. Nothing was installed. Download the latest build from the releases page and install it yourself.',
};

function abort(code, detail) {
  return {
    ok: false,
    code,
    error: ABORT_MESSAGES[code] || 'The update was not installed.',
    ...(detail ? { detail } : {}),
  };
}

// ── Routing ─────────────────────────────────────────────────────────────────

// Which installer a given updater mode uses for the final bundle swap.
//   signed-auto         → Squirrel.Mac via autoUpdater.quitAndInstall
//   private-auto-manual → this file's gated manual swap
//   unsigned-manual     → this file's gated manual swap
function resolveInstallRoute(mode) {
  return mode === 'signed-auto' ? 'squirrel' : 'manual';
}

// ── latest-mac.yml parsing ──────────────────────────────────────────────────

// electron-builder writes base64 SHA-512 (64 raw bytes → 88 base64 chars).
const SHA512_B64 = /^[A-Za-z0-9+/]{86}==$/;

function isSha512B64(v) {
  return typeof v === 'string' && SHA512_B64.test(v);
}

// Minimal, indentation-aware reader for the exact latest-mac.yml shape
// electron-builder emits. Deliberately NOT a general YAML parser: anything it
// does not recognise ends as a malformed result, which aborts the install.
//
// Returns { ok: true, version, path, sha512, files: [{ url, sha512 }] }
//      or { ok: false, reason }
function parseLatestMacYml(text) {
  if (typeof text !== 'string' || text.trim() === '') {
    return { ok: false, reason: 'empty' };
  }
  const out = { ok: true, version: null, path: null, sha512: null, files: [] };
  let current = null;
  for (const rawLine of text.split(/\r?\n/)) {
    if (!rawLine.trim() || /^\s*#/.test(rawLine)) continue;
    const listItem = /^\s*-\s+url:\s*(.+?)\s*$/.exec(rawLine);
    if (listItem) {
      current = { url: unquote(listItem[1]), sha512: null };
      out.files.push(current);
      continue;
    }
    const kv = /^(\s*)([A-Za-z0-9_]+):\s*(.*?)\s*$/.exec(rawLine);
    if (!kv) continue;
    const indent = kv[1].length;
    const key = kv[2];
    const value = unquote(kv[3]);
    if (indent === 0) {
      current = null;
      if (key === 'version') out.version = value;
      else if (key === 'path') out.path = value;
      else if (key === 'sha512') out.sha512 = value;
      continue;
    }
    if (current) {
      if (key === 'sha512') current.sha512 = value;
      else if (key === 'url') current.url = value;
    }
  }
  const anyHash = out.sha512 || out.files.some(f => f.sha512);
  if (!anyHash) return { ok: false, reason: 'no-sha512' };
  if (out.sha512 !== null && !isSha512B64(out.sha512)) {
    return { ok: false, reason: 'bad-sha512-shape' };
  }
  for (const f of out.files) {
    if (f.sha512 !== null && !isSha512B64(f.sha512)) {
      return { ok: false, reason: 'bad-sha512-shape' };
    }
  }
  return out;
}

function unquote(v) {
  const s = String(v).trim();
  if (s.length >= 2 && ((s[0] === "'" && s[s.length - 1] === "'") || (s[0] === '"' && s[s.length - 1] === '"'))) {
    return s.slice(1, -1);
  }
  return s;
}

function basenameOfUrl(u) {
  let s = String(u || '');
  try { s = decodeURIComponent(s); } catch (_) { /* keep raw on bad escapes */ }
  return path.basename(s);
}

// Pick the SHA-512 that the metadata binds to THIS file name. A hash that is
// not bound to the file being installed is not accepted — a bare "some hash
// appears in the document" match would let a multi-artifact manifest vouch for
// the wrong artifact.
//
// `parsed` may be a parseLatestMacYml result or an electron-updater UpdateInfo
// (same field names: version / path / sha512 / files[].url|sha512).
// Returns { ok: true, sha512 } | { ok: false, reason }
function selectExpectedSha512({ parsed, zipBasename }) {
  if (!parsed || typeof parsed !== 'object') return { ok: false, reason: 'no-metadata' };
  const files = Array.isArray(parsed.files) ? parsed.files : [];
  for (const f of files) {
    if (f && f.url && f.sha512 && basenameOfUrl(f.url) === zipBasename) {
      return { ok: true, sha512: f.sha512 };
    }
  }
  if (parsed.path && parsed.sha512 && basenameOfUrl(parsed.path) === zipBasename) {
    return { ok: true, sha512: parsed.sha512 };
  }
  return { ok: false, reason: 'no-entry-for-file' };
}

// ── Gate 1: install source ──────────────────────────────────────────────────

// A packaged app may only install a file that a completed updater download
// handed us. Scanning writable cache directories for "the newest zip" is a
// developer convenience with no provenance whatsoever, so it is refused in
// packaged builds in EVERY updater mode, and in unpackaged builds unless the
// SA_DEV_ALLOW_UPDATE_CACHE_SCAN=1 escape hatch is set explicitly.
const DEV_CACHE_SCAN_ENV = 'SA_DEV_ALLOW_UPDATE_CACHE_SCAN';

function resolveInstallZip({
  isPackaged,
  env = {},
  downloadedZipPath,
  cacheDirs = [],
  deps = {},
}) {
  const exists = deps.exists || (p => fs.existsSync(p));
  const newestZip = deps.selectNewestZip || selectNewestZip;

  if (downloadedZipPath && exists(downloadedZipPath)) {
    return { ok: true, zipPath: downloadedZipPath, source: 'updater-download' };
  }

  const devScanRequested = env[DEV_CACHE_SCAN_ENV] === '1';
  if (!devScanRequested) return abort(ABORT_CODES.NO_VERIFIED_SOURCE);
  // The escape hatch is refused outright in a packaged app — an env var set by
  // whoever launches the shipped binary must never widen the install source.
  if (isPackaged) return abort(ABORT_CODES.NO_VERIFIED_SOURCE, 'cache-scan refused: app is packaged');

  for (const dir of cacheDirs) {
    if (!exists(dir)) continue;
    const found = newestZip(dir);
    if (found) return { ok: true, zipPath: found, source: 'dev-cache-scan' };
  }
  return abort(ABORT_CODES.CACHE_SCAN_EMPTY);
}

// ── Gate 2: published-hash integrity ────────────────────────────────────────

// Fail-closed in every direction: the metadata file must be present, readable,
// parseable, must bind a hash to this exact file name, must agree with the hash
// the feed reported for the download when we have one, and the file's computed
// SHA-512 must equal it. There is no "verification skipped" branch.
function verifyUpdateIntegrity({ zipPath, ymlPath, feedSha512 = null, deps = {} }) {
  const exists     = deps.exists     || (p => fs.existsSync(p));
  const readText   = deps.readText   || (p => fs.readFileSync(p, 'utf8'));
  const computeSha = deps.computeSha512 || computeSha512File;

  if (!exists(ymlPath)) return abort(ABORT_CODES.METADATA_MISSING, ymlPath);

  let text;
  try { text = readText(ymlPath); }
  catch (e) { return abort(ABORT_CODES.METADATA_UNREADABLE, e && e.message); }

  const parsed = parseLatestMacYml(text);
  if (!parsed.ok) return abort(ABORT_CODES.METADATA_MALFORMED, parsed.reason);

  const picked = selectExpectedSha512({ parsed, zipBasename: path.basename(zipPath) });
  if (!picked.ok) return abort(ABORT_CODES.METADATA_NO_ENTRY, picked.reason);

  // When electron-updater told us what the feed published for this download,
  // the on-disk metadata must agree with it. This binds the local file — which
  // sits in a user-writable directory — to metadata that did not come from that
  // same directory. It is an additional constraint, never a substitute: the
  // yml is still required above.
  if (feedSha512 && feedSha512 !== picked.sha512) {
    return abort(ABORT_CODES.METADATA_FEED_MISMATCH);
  }

  let actual;
  try { actual = computeSha(zipPath); }
  catch (e) { return abort(ABORT_CODES.HASH_UNREADABLE, e && e.message); }

  if (actual !== picked.sha512) return abort(ABORT_CODES.SHA512_MISMATCH);

  return { ok: true, sha512: picked.sha512, version: parsed.version || null };
}

// ── Gate 3: code signature + expected signer ────────────────────────────────

// The system codesign tool is always invoked by ABSOLUTE path. A bare
// `codesign` would be resolved through $PATH, so anyone able to prepend a
// directory to the environment the app is launched with could substitute a
// binary that reports a forged pass and defeat Gate 3 entirely.
const CODESIGN_BIN = '/usr/bin/codesign';

// Parse the output of `codesign -dv --verbose=4` (which writes to stderr).
function parseCodesignInfo(text) {
  const s = String(text || '');
  const team = /^TeamIdentifier=(\S+)$/m.exec(s);
  const ident = /^Identifier=(\S+)$/m.exec(s);
  const authorities = (s.match(/^Authority=.*$/gm) || []).map(l => l.slice('Authority='.length));
  const teamId = team && team[1] !== 'not set' ? team[1] : null;
  return {
    adhoc: /^Signature=adhoc$/m.test(s) || /\badhoc\b/.test(s),
    unsigned: /code object is not signed at all/i.test(s),
    teamId,
    identifier: ident ? ident[1] : null,
    authorities,
    hasDeveloperIdAuthority: authorities.some(a => a.startsWith('Developer ID Application')),
  };
}

const TEAM_ID_RE = /^[A-Z0-9]{10}$/;

// `exec(cmd, args)` must return a spawnSync-shaped
// { status, stdout, stderr, error } object.
function runCodesignInfo(bundlePath, exec) {
  let res;
  try { res = exec(CODESIGN_BIN, ['-dv', '--verbose=4', bundlePath]); }
  catch (e) { return { ok: false, detail: e && e.message }; }
  if (!res || res.error) return { ok: false, detail: res && res.error && res.error.message };
  const text = `${res.stdout || ''}\n${res.stderr || ''}`;
  if (res.status !== 0) return { ok: false, detail: text.trim().slice(0, 400) };
  return { ok: true, info: parseCodesignInfo(text) };
}

// Which Developer ID Team the incoming bundle must carry.
//
// 1. An explicit `expectedTeamId` (or `teamId`) stamped into build-info.json by
//    the build wins — build/notarize.js already refuses to notarize a bundle
//    whose TeamIdentifier differs from APPLE_TEAM_ID, so a stamped value and a
//    shipped binary cannot disagree.
// 2. Otherwise the running bundle's own Developer ID Team is used: an update is
//    only swapped in if it is signed by whoever signed the app now running.
// 3. If neither yields a Team ID — notably for an unsigned build, which is what
//    `--config.mac.identity=null` produces — there is nothing to compare
//    against and the swap is refused. This is the intended fail-closed outcome,
//    not a degraded mode.
function resolveExpectedSigner({ buildInfo = {}, hostBundlePath, deps = {} }) {
  const stamped = buildInfo.expectedTeamId || buildInfo.teamId;
  if (typeof stamped === 'string' && TEAM_ID_RE.test(stamped.trim())) {
    return { ok: true, teamId: stamped.trim(), source: 'build-info' };
  }
  if (!hostBundlePath || !deps.exec) return abort(ABORT_CODES.NO_EXPECTED_SIGNER, 'no stamped team id and no host bundle to read');

  const read = runCodesignInfo(hostBundlePath, deps.exec);
  if (!read.ok) return abort(ABORT_CODES.NO_EXPECTED_SIGNER, `host bundle signature unreadable: ${read.detail || 'unknown'}`);
  const info = read.info;
  if (info.adhoc || !info.hasDeveloperIdAuthority || !info.teamId || !TEAM_ID_RE.test(info.teamId)) {
    return abort(ABORT_CODES.NO_EXPECTED_SIGNER, 'running bundle carries no Developer ID Team identifier');
  }
  return { ok: true, teamId: info.teamId, source: 'host-bundle' };
}

// Full-strength signature check on the extracted bundle, before anything is
// moved. Both halves must pass: the structural verification AND the identity.
function verifyBundleSignature({ bundlePath, expectedTeamId, deps = {} }) {
  const exec = deps.exec;
  if (!exec) return abort(ABORT_CODES.CODESIGN_UNAVAILABLE, 'no exec dependency supplied');
  if (!expectedTeamId || !TEAM_ID_RE.test(expectedTeamId)) {
    return abort(ABORT_CODES.NO_EXPECTED_SIGNER, 'expected team id missing or malformed');
  }

  let verify;
  try { verify = exec(CODESIGN_BIN, ['--verify', '--deep', '--strict', '--verbose=2', bundlePath]); }
  catch (e) { return abort(ABORT_CODES.CODESIGN_UNAVAILABLE, e && e.message); }
  if (!verify || verify.error) {
    return abort(ABORT_CODES.CODESIGN_UNAVAILABLE, verify && verify.error && verify.error.message);
  }
  if (verify.status !== 0) {
    const detail = `${verify.stdout || ''}\n${verify.stderr || ''}`.trim().slice(0, 400);
    return abort(ABORT_CODES.CODESIGN_VERIFY_FAILED, detail);
  }

  const read = runCodesignInfo(bundlePath, exec);
  if (!read.ok) return abort(ABORT_CODES.CODESIGN_UNAVAILABLE, read.detail);
  const info = read.info;
  if (info.adhoc || info.unsigned) return abort(ABORT_CODES.SIGNER_MISMATCH, 'bundle is ad-hoc signed or unsigned');
  if (!info.hasDeveloperIdAuthority) return abort(ABORT_CODES.SIGNER_MISMATCH, 'no Developer ID Application authority');
  if (info.teamId !== expectedTeamId) {
    return abort(ABORT_CODES.SIGNER_MISMATCH, `team ${info.teamId || 'none'} != expected ${expectedTeamId}`);
  }
  return { ok: true, teamId: info.teamId, identifier: info.identifier };
}

// ── Bundle discovery ────────────────────────────────────────────────────────

// Find the single .app directory in an expanded archive (top level, then one
// level down — the two shapes electron-builder produces). More than one match
// is ambiguous and is treated as no match.
function findAppBundle(dir, fsLike = fs) {
  const hits = [];
  const scan = (d, depth) => {
    let entries;
    try { entries = fsLike.readdirSync(d, { withFileTypes: true }); }
    catch (_) { return; }
    for (const e of entries) {
      const name = typeof e === 'string' ? e : e.name;
      const full = path.join(d, name);
      let isDir;
      if (typeof e !== 'string' && typeof e.isDirectory === 'function') isDir = e.isDirectory();
      else { try { isDir = fsLike.statSync(full).isDirectory(); } catch (_) { isDir = false; } }
      if (!isDir) continue;
      if (name.endsWith('.app')) { hits.push(full); continue; }
      if (depth < 1) scan(full, depth + 1);
    }
  };
  scan(dir, 0);
  return hits.length === 1 ? hits[0] : null;
}

// ── Generated swap script ───────────────────────────────────────────────────

// Shell-escape by wrapping in single quotes (the only safe method).
function shellQuote(s) {
  return "'" + String(s).replace(/'/g, "'\\''") + "'";
}

// The detached script that runs after the app quits.
//
// It receives an ALREADY EXTRACTED and ALREADY SIGNATURE-CHECKED bundle: it
// does not expand archives, does not choose which bundle to install, and does
// not touch Gatekeeper state. It re-runs codesign immediately before the swap
// so the window between the in-process check and the move is covered, and it
// restores the previous bundle on any failure.
//
// The re-check is TWO checks, and both are load-bearing. `--verify --deep
// --strict` proves the bundle's signature is structurally intact; it says
// nothing about WHO signed it, so on its own it accepts any correctly-signed
// app including one from another Developer ID Team. The identity comparison
// below is what makes the re-check mean the same thing the in-process gate
// meant (verifyBundleSignature, `info.teamId !== expectedTeamId` →
// SIGNER_MISMATCH). Without it a bundle substituted into the staging directory
// during the <=60s quit wait installs.
//
// This NARROWS the window, it does not close it: a swap between the -dv read
// and the `mv` remains possible. Do not describe the result as atomic.
//
// Deliberately absent: any step that clears the macOS quarantine extended
// attribute. Nothing in the runtime install path may strip Gatekeeper state
// from a bundle it is about to launch. tests/updater-install-gate.test.js
// asserts this against the generated string and against this source file.
function buildSwapScript({ appPid, stagedBundlePath, expectedTeamId, appPath, tempDir }) {
  const staged = shellQuote(stagedBundlePath);
  const target = shellQuote(appPath);
  const backup = shellQuote(`${appPath}.bak`);
  const temp   = shellQuote(tempDir);
  // Stays total — a missing or malformed value degrades to '' and the script's
  // own guard refuses the swap. Same validator the in-process gate uses, so a
  // value that would fail there cannot be interpolated here.
  const team = (typeof expectedTeamId === 'string' && TEAM_ID_RE.test(expectedTeamId.trim()))
    ? shellQuote(expectedTeamId.trim())
    : "''";
  return `#!/bin/bash
set -u

APP_PID=${Number(appPid)}

# Wait for the app to fully quit (poll up to 60s)
for i in $(seq 1 60); do
  if ! kill -0 "$APP_PID" 2>/dev/null; then break; fi
  sleep 1
done

if [ ! -d ${staged} ]; then
  echo "Staged update bundle is missing — nothing was installed."
  exit 1
fi

# Re-check the staged bundle immediately before the swap. Covers the gap
# between the in-process check and this move.
if ! /usr/bin/codesign --verify --deep --strict ${staged}; then
  echo "Staged update bundle failed codesign re-check — nothing was installed."
  rm -rf ${temp}
  exit 1
fi

EXPECTED_TEAM=${team}

if [ -z "$EXPECTED_TEAM" ]; then
  echo "No expected Developer ID Team was staged for this swap — nothing was installed."
  rm -rf ${temp}
  exit 1
fi

# --verify proves the signature is intact, not who made it. Compare the signing
# team too. codesign -dv writes to STDERR, so the redirect must be INSIDE the
# command substitution. Extraction is pure bash (no grep/awk/sed) because a
# PATH-resolved helper is substitutable by whoever controls the launch env.
if ! SIG_INFO=$(/usr/bin/codesign -dv --verbose=4 ${staged} 2>&1); then
  echo "Staged update bundle signature could not be read — nothing was installed."
  rm -rf ${temp}
  exit 1
fi

ACTUAL_TEAM=""
while IFS= read -r sig_line; do
  case "$sig_line" in
    TeamIdentifier=*) ACTUAL_TEAM="\${sig_line#TeamIdentifier=}"; break ;;
  esac
done <<< "$SIG_INFO"

if [ "$ACTUAL_TEAM" != "$EXPECTED_TEAM" ]; then
  echo "Staged update bundle is not signed by the Developer ID Team this build requires — nothing was installed."
  rm -rf ${temp}
  exit 1
fi

rm -rf ${backup}
if ! mv ${target} ${backup}; then
  echo "Could not move the current app aside — nothing was installed."
  rm -rf ${temp}
  exit 1
fi

if ! mv ${staged} ${target}; then
  mv ${backup} ${target}
  echo "Update failed — previous app restored."
  rm -rf ${temp}
  exit 1
fi

# Only discard the backup once the swapped-in bundle is structurally an app.
if [ ! -f ${target}/Contents/Info.plist ]; then
  rm -rf ${target}
  mv ${backup} ${target}
  echo "Swapped bundle was not a usable app — previous app restored."
  rm -rf ${temp}
  exit 1
fi

rm -rf ${backup}
rm -rf ${temp}
rm -f "$0"

open ${target}
`;
}

// ── Composed install plan ───────────────────────────────────────────────────

// Runs every gate in order and returns either a refusal or the exact script to
// run. main.js does the I/O; this decides.
//
// deps: { exists, readText, computeSha512, selectNewestZip, exec, extractZip,
//         findAppBundle }
//   extractZip(zipPath, destDir) -> { ok: true } | { ok: false, detail }
function planManualInstall({
  mode,
  platform,
  isPackaged,
  env = {},
  buildInfo = {},
  downloadedZipPath = null,
  feedSha512 = null,
  cacheDirs = [],
  appPath,
  tempDir,
  appPid,
  deps = {},
}) {
  const withMode = (r) => ({ ...r, mode: mode || null });

  if (platform !== 'darwin') return withMode(abort(ABORT_CODES.UNSUPPORTED_PLATFORM, platform));

  const src = resolveInstallZip({ isPackaged, env, downloadedZipPath, cacheDirs, deps });
  if (!src.ok) return withMode(src);

  const ymlPath = path.join(path.dirname(src.zipPath), 'latest-mac.yml');
  const integrity = verifyUpdateIntegrity({ zipPath: src.zipPath, ymlPath, feedSha512, deps });
  if (!integrity.ok) return withMode(integrity);

  // Resolved BEFORE expanding the archive so a build that can name no expected
  // signer refuses without writing anything to disk.
  const signer = resolveExpectedSigner({ buildInfo, hostBundlePath: appPath, deps });
  if (!signer.ok) return withMode(signer);

  const extract = deps.extractZip
    ? deps.extractZip(src.zipPath, tempDir)
    : { ok: false, detail: 'no extractZip dependency supplied' };
  if (!extract || !extract.ok) return withMode(abort(ABORT_CODES.EXTRACT_FAILED, extract && extract.detail));

  const finder = deps.findAppBundle || findAppBundle;
  const bundlePath = finder(tempDir);
  if (!bundlePath) return withMode(abort(ABORT_CODES.NO_APP_BUNDLE, tempDir));

  const sig = verifyBundleSignature({ bundlePath, expectedTeamId: signer.teamId, deps });
  if (!sig.ok) return withMode(sig);

  return {
    ok: true,
    mode: mode || null,
    zipPath: src.zipPath,
    source: src.source,
    bundlePath,
    teamId: signer.teamId,
    signerSource: signer.source,
    version: integrity.version,
    script: buildSwapScript({
      appPid, stagedBundlePath: bundlePath, expectedTeamId: signer.teamId, appPath, tempDir,
    }),
  };
}

// ---------------------------------------------------------------------------
// Release 18 lane F2: the team's update ring. Pure; main.js asks it at the
// install decision (installUpdateNow and the before-quit install).
//
// ringDecision({ ring, releasedAt, now, holdHours, earlyHealthy, autoUpdatePaused, deviceId })
//   ring           { early_device_ids: [server device id] } (org flag `ring`; by
//                  default the writer device: "the main Mac gets updates first")
//   releasedAt     the downloaded release's date (UpdateInfo.releaseDate) or null
//   now            ms
//   holdHours      ring.hold_hours (0..720); default DEFAULT_RING_HOLD_HOURS
//   earlyHealthy   an early device reports the new version with zero verify
//                  failures and zero shrink blocks (device_health_list)
//   autoUpdatePaused  org flag auto_update_paused
//   deviceId       this Mac's server device id (null: not in a team)
// → { install:boolean, reason, waitUntil:ISO|null, message:string|null }
//   paused        the team paused updates: never install
//   no_team       not in a team: no ring
//   no_ring       no early device known: no ring
//   early         this Mac is an early device: install now
//   early_healthy an early device runs it cleanly and the hold has passed
//   max_wait      MAX_RING_WAIT_HOURS after release: install anyway (a ring
//                 never strands a Mac on an old version for good)
//   ring_hold     wait (waitUntil when the release date is known)
const DEFAULT_RING_HOLD_HOURS = 24;
const MAX_RING_WAIT_HOURS = 7 * 24;
const RING_HOLD_CODE = 'E_UPDATE_RING_HOLD';
const RING_PAUSED_CODE = 'E_UPDATE_PAUSED_BY_TEAM';

// The clock the ring's max-wait runs on: the feed's releaseDate when it parses,
// otherwise the moment the update was downloaded, so a feed with no (or a bad)
// date can never hold a Mac forever.
function ringClockStart(releaseDate, downloadedAtMs = Date.now()) {
  if ((typeof releaseDate === 'string' || typeof releaseDate === 'number') && Number.isFinite(new Date(releaseDate).getTime())) return String(releaseDate);
  return Number.isFinite(downloadedAtMs) ? new Date(downloadedAtMs).toISOString() : null;
}

function ringDecision({ ring = null, releasedAt = null, now = Date.now(), holdHours = null, earlyHealthy = false, autoUpdatePaused = false, deviceId = null } = {}) {
  const out = (install, reason, waitUntil = null, message = null) => ({ install, reason, waitUntil, message });
  if (autoUpdatePaused === true) return out(false, 'paused', null, 'Updates are paused for your team right now.');
  if (typeof deviceId !== 'string' || !deviceId) return out(true, 'no_team');
  const early = ring && Array.isArray(ring.early_device_ids) ? ring.early_device_ids.filter((x) => typeof x === 'string' && x) : [];
  if (!early.length) return out(true, 'no_ring');
  if (early.includes(deviceId)) return out(true, 'early');
  const ringHold = ring && Number.isInteger(ring.hold_hours) ? ring.hold_hours : null;
  const hold = Number.isInteger(holdHours) && holdHours >= 0 ? holdHours : (ringHold !== null && ringHold >= 0 ? ringHold : DEFAULT_RING_HOLD_HOURS);
  const released = typeof releasedAt === 'string' || typeof releasedAt === 'number' ? new Date(releasedAt).getTime() : NaN;
  const known = Number.isFinite(released);
  const elapsedH = known ? (Number(now) - released) / 3600000 : null;
  if (earlyHealthy === true && (hold === 0 || !known || elapsedH >= hold)) return out(true, 'early_healthy');
  if (known && elapsedH >= MAX_RING_WAIT_HOURS) return out(true, 'max_wait');
  const waitMs = known ? released + (earlyHealthy === true ? hold : MAX_RING_WAIT_HOURS) * 3600000 : null;
  const waitUntil = waitMs !== null && Number.isFinite(waitMs) ? new Date(waitMs).toISOString() : null;
  return out(false, 'ring_hold', waitUntil, earlyHealthy === true
    ? 'This update installs here a little later, after the main Mac has run it for a while.'
    : 'This update installs here after the main Mac has run it without problems.');
}

module.exports = {
  ringClockStart,
  isSignedBuild,
  isNotarizedBuild,
  isPrivateFeedBuild,
  shouldUseAutoUpdater,
  defaultUpdaterMode,
  resolveUpdateToken,
  // 404 log-quieting (perf 3.6a)
  NO_UPDATE_FEED_404_FINGERPRINT,
  ASSET_DOWNLOAD_URL_FINGERPRINT,
  NO_UPDATE_FEED_QUIET_MESSAGE,
  isNoUpdateFeed404,
  classifyUpdaterError,
  sanitizeUpdaterErrorMessage,
  DISABLE_UPDATES_ENV,
  UPDATES_DISABLED_CODE,
  UPDATES_DISABLED_MESSAGE,
  DISABLE_TOKENS,
  KEEP_TOKENS,
  updaterDisabledDecision,
  updatesDisabled,
  updatesDisabledStatus,
  createUpdaterEntryPoints,
  computeSha512File,
  selectNewestZip,
  // S-01 install gate
  ABORT_CODES,
  ABORT_MESSAGES,
  DEV_CACHE_SCAN_ENV,
  resolveInstallRoute,
  parseLatestMacYml,
  selectExpectedSha512,
  resolveInstallZip,
  verifyUpdateIntegrity,
  CODESIGN_BIN,
  parseCodesignInfo,
  resolveExpectedSigner,
  verifyBundleSignature,
  findAppBundle,
  shellQuote,
  buildSwapScript,
  planManualInstall,
  // Release 18 lane F2: the team's update ring
  ringDecision,
  DEFAULT_RING_HOLD_HOURS,
  MAX_RING_WAIT_HOURS,
  RING_HOLD_CODE,
  RING_PAUSED_CODE,
};
