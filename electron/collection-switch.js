'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Collection switch — "collector mode" (owner ruling 2026-11-20, 1.8.4)
// ─────────────────────────────────────────────────────────────────────────────
// HISTORY. 1.5.4 item 154-1 (owner ruling 2026-08-29) hard-disabled collection
// in every installed build: only the test/dev override below could turn it on,
// and there was no settings key and no UI. In practice the team's sweeps then
// ran only because the developer launched the app from source with that
// override on his own Mac.
//
// THE 2026-11-20 RULING (narrow reversal, for the handoff to the team):
//   • An installed build may run the EXISTING scheduled social sweep on exactly
//     one Mac per team: the Mac that is locally switched to "collector" (the
//     persisted per-install setting `collectorMode`, below) AND is the org's
//     server-designated evidence writer. The designation stays the authority:
//     electron/main.js runSchedulerCheck keeps the SD-60 writer gate and the
//     confirmed-reader gate, and refuses a setting-enabled collector whose
//     server-confirmed edition role is not 'writer'.
//   • Every other Mac stays collection-OFF exactly as before (the setting
//     defaults off, an upgrade changes nothing, and it never travels in a
//     workspace bundle: it is not in workspace-transfer's allowlist).
//   • NOTHING ELSE about collection changes. electron/tos-guard.js and
//     electron/capture/contract.js are untouched; no new platforms, no deeper
//     or wider collection, no frequency beyond the scheduler's own settings.
//     For-Artists streaming captures stay manual exactly as they are.
//
// WHAT THIS SWITCH GATES (the same four choke points as 154-1, all reading
// isCollectionEnabled(), so they always agree within one process):
//   1. the scheduler tick and its arming (electron/main.js runSchedulerCheck,
//      startScheduler);
//   2. the runner funnel (electron/scraper-runner.js _runScraperInternal,
//      reached by every scrape entry point);
//   3. the post-refresh IPC path that bypasses the runner (ipc-handlers.js
//      V2.POST_DETAIL_REFRESH);
//   4. the boot payload the renderer reads (app:build-identity
//      `automatedScrapingEnabled`), so a control is never drawn live where the
//      backend would refuse it.
//
// READ ONCE PER LAUNCH. The setting is read the first time it is needed and
// held for the life of the process (the same discipline as settings.teamCapture
// in electron/v2/sync/team-flags.js). A change in Settings applies after a
// restart and the UI says so. This keeps the four choke points consistent: the
// scheduler is either armed for this whole launch or not at all.
//
// ── The env override (unchanged) ─────────────────────────────────────────────
//   SA_ENABLE_COLLECTION=1 is the TEST/DEV override. The test suite sets it
//   (package.json `test` → scripts/test-isolated.sh), and a developer can use
//   it to exercise a collection path. With it set, behaviour is exactly as
//   before this ruling: no confirmed-writer requirement is added on top of the
//   existing gates. Only the exact string '1' counts.
//
// Error discipline mirrors electron/tos-guard.js: a thrown Error carrying a
// stable `.code`, so the existing `{ success:false, code, plainCause }`
// surfacing in electron/ipc-handlers.js works unchanged and the renderer shows
// a plain-English cause rather than a raw stack.
// ─────────────────────────────────────────────────────────────────────────────

/** Stable error code carried by assertLocalCollectionEnabled's throw. */
const COLLECTION_DISABLED = 'COLLECTION_DISABLED';

/** The persisted per-install setting (settings.json, strictly boolean). */
const SETTING_KEY = 'collectorMode';

/** The env override. */
const ENV_KEY = 'SA_ENABLE_COLLECTION';

/**
 * Plain-English cause, shown to the user verbatim by the IPC error shape.
 * One sentence, product voice, no jargon and no blame.
 */
const COLLECTION_DISABLED_MESSAGE =
  'Sweeps run on the team’s collector Mac. This Mac reads and reports on '
  + 'data that has already been collected.';

// ── the persisted setting, read lazily and held for the process ─────────────

function _defaultSettingsLoader() {
  // Lazy: the settings store pulls in Electron's userData path. Outside the
  // app (plain node tests) this throws, which reads as OFF and is not latched.
  return require('./store/settings-store').loadSettings();
}

let _loader = _defaultSettingsLoader;
let _reader = null; // test seam: () => boolean, else from _loader
let _latched = undefined; // undefined = not read yet; else the boolean held

/** Pure: does a settings object switch this Mac to collector? Strictly `true`. */
function settingWantsCollector(settings) {
  return !!settings && typeof settings === 'object' && settings[SETTING_KEY] === true;
}

/** The persisted collector wish as this process started with it (read once). */
function persistedCollectorMode() {
  if (_latched !== undefined) return _latched;
  let v;
  try { v = _reader ? _reader() === true : settingWantsCollector(_loader()); } catch (_) { return false; }
  _latched = v;
  return v;
}

function _envOn() {
  return typeof process !== 'undefined'
    && !!process.env
    && process.env[ENV_KEY] === '1';
}

/**
 * Is data collection permitted in THIS process?
 *
 * TRUE when the test/dev override is set (SA_ENABLE_COLLECTION === '1', read
 * live on every call), OR when this Mac's persisted collector setting
 * (settings.collectorMode, read once per launch) is on. Default: false.
 * @returns {boolean}
 */
function isCollectionEnabled() {
  if (_envOn()) return true;
  return persistedCollectorMode() === true;
}

/**
 * Where the answer comes from: 'env' (the dev/test override), 'setting' (this
 * Mac is switched to collector), or 'off'. A setting-enabled collector must
 * also be the server-confirmed writer before the scheduler fires (main.js).
 * @returns {'env'|'setting'|'off'}
 */
function collectionSource() {
  if (_envOn()) return 'env';
  return persistedCollectorMode() === true ? 'setting' : 'off';
}

/**
 * For the UI: what runs now vs what is saved.
 *   settingNow  the value currently saved in settings (null = not readable)
 * → { effective, source, setting, pending }  pending = a restart would change it
 */
function collectorSwitchState({ settingNow = null } = {}) {
  const source = collectionSource();
  const effective = source !== 'off';
  const wanted = settingNow === null || settingNow === undefined ? null : settingNow === true;
  const running = persistedCollectorMode() === true;
  const pending = source !== 'env' && wanted !== null && wanted !== running;
  return { effective, source, setting: wanted, pending };
}

/**
 * Throw BEFORE any collection work happens (no run row, no browser window, no
 * network request) when collection is disabled in this process.
 *
 * Mirrors tosGuard.assertCollectionAllowed's contract: silent when allowed,
 * throws an Error with a stable `.code` when not.
 * @param {string} [context] e.g. 'scrape' | 'capture' | 'post-refresh' — for logs only.
 */
function assertLocalCollectionEnabled(context = 'collection') {
  if (isCollectionEnabled()) return;
  const err = new Error(COLLECTION_DISABLED_MESSAGE);
  err.code = COLLECTION_DISABLED;
  err.context = String(context || 'collection');
  throw err;
}

// Test seams. A reader or loader that throws reads as OFF.
function _setSettingReaderForTests(fn) {
  _reader = typeof fn === 'function' ? fn : null;
  _latched = undefined;
}
function _setSettingsLoaderForTests(fn) {
  _loader = typeof fn === 'function' ? fn : _defaultSettingsLoader;
  _latched = undefined;
}
function _resetForTests() {
  _reader = null;
  _loader = _defaultSettingsLoader;
  _latched = undefined;
}

module.exports = {
  COLLECTION_DISABLED,
  COLLECTION_DISABLED_MESSAGE,
  SETTING_KEY,
  ENV_KEY,
  isCollectionEnabled,
  collectionSource,
  collectorSwitchState,
  settingWantsCollector,
  persistedCollectorMode,
  assertLocalCollectionEnabled,
  _setSettingReaderForTests,
  _setSettingsLoaderForTests,
  _resetForTests,
};
