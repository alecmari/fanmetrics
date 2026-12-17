'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateSettingsPatch, ALLOWED_SETTINGS_KEYS } = require('../electron/shared/validate');

// 1. Reject __proto__ key (prototype pollution vector)
test('validateSettingsPatch rejects __proto__ key', () => {
  // Construct the patch with a dangerous key using Object.defineProperty so the
  // key is own but doesn't actually mutate Object.prototype.
  const patch = {};
  Object.defineProperty(patch, '__proto__', { value: { pwn: 1 }, enumerable: true, configurable: true });
  assert.throws(
    () => validateSettingsPatch(patch),
    /Forbidden settings key/
  );
});

// 2. Reject prototype key
test('validateSettingsPatch rejects prototype key', () => {
  const patch = {};
  Object.defineProperty(patch, 'prototype', { value: {}, enumerable: true, configurable: true });
  assert.throws(
    () => validateSettingsPatch(patch),
    /Forbidden settings key/
  );
});

// 3. Reject constructor key
test('validateSettingsPatch rejects constructor key', () => {
  const patch = {};
  Object.defineProperty(patch, 'constructor', { value: {}, enumerable: true, configurable: true });
  assert.throws(
    () => validateSettingsPatch(patch),
    /Forbidden settings key/
  );
});

// 4. Reject unknown key
test('validateSettingsPatch rejects unknown key', () => {
  assert.throws(
    () => validateSettingsPatch({ unknownKey: 'value' }),
    /Unknown settings key/
  );
});

// 5. Accept all allowed keys with representative valid values
test('validateSettingsPatch accepts all allowed keys with valid values', () => {
  // Build a patch that exercises every key in the allowlist.
  // API token must be >= 20 chars, no spaces, no URL prefix.
  const patch = {
    apifyToken: 'apify_api_XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX',
    youtubeApiKey: 'AIzaSyXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX',
    autoScrapeEnabled: true,
    autoScrapeHour: 9,
    aiEnabled: false,
    // RETIRED 2026-08-31 (LLM removal): `aiModel`, `aiGpuLayers`, `aiContextSize`
    // and `aiLoraAdapters` left the allowlist with electron/ai/**, their only
    // reader. They are pinned as REJECTED below. `aiEnabled` STAYS — it is a
    // plain persisted preference the workspace read model surfaces, not LLM
    // machinery.
    // RETIRED 2026-08-27 (U7): `aiRunOnBattery` left the allowlist with its only
    // reader, `electron/ai/auto-analysis.js`. It is pinned as REJECTED below
    // rather than merely deleted from this patch, so a future re-add has to be
    // deliberate.
    theme: 'dark',
    analyticsRetentionDays: 365,
    notificationsEnabled: true,
    // 2026-09-24 optimize-16 — U20 adds the menu-bar switch to the allowlist.
    menuBarEnabled: true,
    // 2026-09-27 optimize-16 W2 integration (u211): the captures line switch.
    menuBarCaptures: true,
    // 2026-09-27 optimize-16 w2c: View › Text size per display (app-menu.js).
    textZoomByDisplay: { 1: 1.25 },
    checkForUpdates: true,
    uiTheme: { mode: 'dark', preset: 'indigo', cardStyle: 'outlined', customHue: null, customChroma: null },
    autoScrapePerArtist: {},
    creativeAnalysisEnabled: false,
    creativeAnalysisAutoQueue: false,
    // Bug 6.5 — Facebook exact-followers (Page Access Token + manual overrides).
    facebookAccessToken: 'EAAExampleLongLivedPageTokenXXXXXXXXX',
    facebookManualFollowers: { eliasthornemusic: 12345 },
    // Bug 6.6 — Google Sheets sync (service-account JSON path + sheet ID +
    // auto-sync toggle).
    sheetsServiceAccountJsonPath: '/absolute/path/to/service-account.json',
    sheetsSpreadsheetId: '1AbCDefGhIJKlmnopQRSTuvWXyz1234567890abcdef',
    sheetsAutoSyncEnabled: false,
    // Twitch Helix credentials — Client ID (non-secret default) + Client Secret
    // (redacted at the IPC boundary).
    twitchClientId: 'abcdefghijklmnopqrstuvwxyz0123',
    twitchClientSecret: 'twitchsecretXXXXXXXXXXXXXXXXXX',
    // W1 settings cluster — workspace identity + export defaults.
    workspaceName: 'My Workspace',
    workspaceTimezone: 'America/New_York',
    exportDefaults: { reportFormat: 'pdf', ssFormat: 'csv', ssRange: 'ytd' },
    // W2 — scraping accuracy toggles.
    scrapingPreferExact: true,
    scrapingAlertDrop: true,
    scrapingFlagRounded: false,
    roundedConfirmed: { 'abc123_instagram': true },
    // W6 — scheduler cadence settings.
    scrapingFrequency: 'weekly',
    scrapingDayOfWeek: 'sun',
    // Per-artist capture session scopes.
    captureSessionScopes: { 'a1b2c3d4-e5f6-7890-abcd-ef1234567890:spotify': 'artist' },
    // Team & Devices relay sync metadata. Device id/label are not generic
    // settings-patch keys; the team identity module owns those.
    teamSyncEnabled: false,
    teamAutoSyncEnabled: true,
    teamLastSyncAt: null,
    // U2 (internal-alpha campaign §4-U2) — cloud v2 sync cadence toggle.
    syncAutoAfterScrape: true,
    // FU-SY-6 — the in-app sync master switch.
    inappSyncEnabled: false,
    // 1.5.2 — the "What's new" popup's one key: the last app version whose
    // release notes this install has seen. String-only.
    lastSeenVersion: '1.5.2',
    // 1.7 M4 — first-run Welcome flag + the two keep-running switches.
    welcomeDone: true,
    openAtLogin: true,
    keepAwake: true,
    // 1.6 B5 — the Status screen's red-row Mac notification switch.
    statusNotifyEnabled: true,
    // 1.6 B5 — nightly automatic database backup switch.
    nightlyBackups: true,
    // 1.7 edition sync flags (default off; strictly boolean).
    editionSync: true,
    observationDrain: false,
    // Release 18 — "Streaming captures on this Mac" (strictly boolean).
    teamCapture: false,
    // 1.8.4 — "This Mac is the team's collector" (strictly boolean).
    collectorMode: false,
  };
  // Should not throw
  assert.doesNotThrow(() => validateSettingsPatch(patch));
  // ALLOWED_SETTINGS_KEYS must match the keys we tested so no key is silently skipped.
  const patchKeys = new Set(Object.keys(patch));
  for (const k of ALLOWED_SETTINGS_KEYS) {
    assert.ok(patchKeys.has(k), `Test patch is missing allowed key: ${k}`);
  }
});

// FU-SY-6 — the master switch is strictly boolean.
test('validateSettingsPatch accepts inappSyncEnabled booleans, both ways', () => {
  assert.deepEqual(validateSettingsPatch({ inappSyncEnabled: true }), { inappSyncEnabled: true });
  assert.deepEqual(validateSettingsPatch({ inappSyncEnabled: false }), { inappSyncEnabled: false });
});

test('validateSettingsPatch rejects a NON-boolean inappSyncEnabled — a truthy string cannot switch sync on', () => {
  for (const bad of ['true', 'yes', 1, 0, null, {}, []]) {
    assert.throws(
      () => validateSettingsPatch({ inappSyncEnabled: bad }),
      /inappSyncEnabled must be a boolean/,
      `${JSON.stringify(bad)} must be refused`
    );
  }
});

// 1.7 M4 — the Welcome flag and the two keep-running switches are strictly boolean.
test('validateSettingsPatch accepts welcomeDone / openAtLogin / keepAwake booleans and rejects anything else', () => {
  for (const key of ['welcomeDone', 'openAtLogin', 'keepAwake', 'editionSync', 'observationDrain', 'teamCapture', 'collectorMode']) {
    assert.deepEqual(validateSettingsPatch({ [key]: true }), { [key]: true });
    assert.deepEqual(validateSettingsPatch({ [key]: false }), { [key]: false });
    for (const bad of ['true', 'yes', 1, 0, null, {}, []]) {
      assert.throws(() => validateSettingsPatch({ [key]: bad }), new RegExp(`${key} must be a boolean`), `${key}=${JSON.stringify(bad)}`);
    }
  }
});

// 6. Reject autoScrapeHour with NaN
test('validateSettingsPatch rejects autoScrapeHour NaN', () => {
  assert.throws(
    () => validateSettingsPatch({ autoScrapeHour: NaN }),
    /finite/
  );
});

// 7. autoScrapeHour of 25 clamps to 23 (existing behavior: clamp not reject)
test('validateSettingsPatch clamps autoScrapeHour 25 to 23', () => {
  const out = validateSettingsPatch({ autoScrapeHour: 25 });
  assert.equal(out.autoScrapeHour, 23);
});

// 8. Reject apifyToken as non-string
test('validateSettingsPatch rejects apifyToken as number', () => {
  assert.throws(
    () => validateSettingsPatch({ apifyToken: 123 }),
    /Unsupported type/
  );
});

// The four aiLoraAdapters shape tests that stood here were removed 2026-08-31
// with the LLM subsystem — the key is no longer allowlisted, so its bespoke
// validation branch is gone. Rejection is pinned further below instead.

// W2 — scraping accuracy toggle validators

test('validateSettingsPatch accepts scrapingPreferExact boolean', () => {
  assert.doesNotThrow(() => validateSettingsPatch({ scrapingPreferExact: true }));
  assert.doesNotThrow(() => validateSettingsPatch({ scrapingPreferExact: false }));
});

test('validateSettingsPatch rejects scrapingPreferExact non-boolean', () => {
  assert.throws(
    () => validateSettingsPatch({ scrapingPreferExact: 'yes' }),
    /scrapingPreferExact must be a boolean/
  );
});

test('validateSettingsPatch accepts scrapingAlertDrop boolean', () => {
  assert.doesNotThrow(() => validateSettingsPatch({ scrapingAlertDrop: true }));
  assert.doesNotThrow(() => validateSettingsPatch({ scrapingAlertDrop: false }));
});

test('validateSettingsPatch rejects scrapingAlertDrop non-boolean', () => {
  assert.throws(
    () => validateSettingsPatch({ scrapingAlertDrop: 1 }),
    /scrapingAlertDrop must be a boolean/
  );
});

test('validateSettingsPatch accepts scrapingFlagRounded boolean', () => {
  assert.doesNotThrow(() => validateSettingsPatch({ scrapingFlagRounded: false }));
  assert.doesNotThrow(() => validateSettingsPatch({ scrapingFlagRounded: true }));
});

test('validateSettingsPatch rejects scrapingFlagRounded non-boolean', () => {
  assert.throws(
    () => validateSettingsPatch({ scrapingFlagRounded: 0 }),
    /scrapingFlagRounded must be a boolean/
  );
});

test('validateSettingsPatch accepts valid roundedConfirmed map', () => {
  assert.doesNotThrow(() => validateSettingsPatch({
    roundedConfirmed: { 'acct123_instagram': true, 'acct456_tiktok': false },
  }));
});

test('validateSettingsPatch accepts empty roundedConfirmed map', () => {
  assert.doesNotThrow(() => validateSettingsPatch({ roundedConfirmed: {} }));
});

test('validateSettingsPatch rejects roundedConfirmed with non-boolean values', () => {
  assert.throws(
    () => validateSettingsPatch({ roundedConfirmed: { 'acct123_instagram': 'yes' } }),
    /must be a boolean/
  );
});

test('validateSettingsPatch rejects roundedConfirmed with unsafe key characters', () => {
  assert.throws(
    () => validateSettingsPatch({ roundedConfirmed: { 'acct/bad': true } }),
    /unsafe characters/
  );
});

test('validateSettingsPatch rejects roundedConfirmed as array', () => {
  assert.throws(
    () => validateSettingsPatch({ roundedConfirmed: [] }),
    /must be an object/
  );
});

// ---------------------------------------------------------------------------
// U7 RETIREMENT PIN (2026-08-27) — the auto-analysis settings surface is GONE.
//
// `electron/ai/auto-analysis.js` retired under the owner's U7 ruling once engine
// findings reached the Today feed (PROGRESS.md:143;
// HANDOFF-TRIPLE-CAMPAIGN-20260825.md §2.7). It was the ONLY reader of both keys
// below, so both are now unwritable rather than merely unread — a settings key
// the renderer can still write but nothing consults is exactly the stale-key
// accumulation this allowlist exists to prevent.
//
// This is pinned as a REJECTION and not as an omission: deleting the key from
// the accept-everything patch above would have let a future edit silently
// re-add it. Restoring either key must be a deliberate change that fails here
// first.
// ---------------------------------------------------------------------------

test('U7: validateSettingsPatch REJECTS aiRunOnBattery — auto-analysis, its only reader, retired', () => {
  assert.throws(
    () => validateSettingsPatch({ aiRunOnBattery: false }),
    /Unknown settings key/
  );
});

test('2026-08-31 LLM removal: validateSettingsPatch REJECTS the four llama-engine keys', () => {
  for (const [key, value] of [
    ['aiModel', 'llama-3.2-3b'],
    ['aiGpuLayers', 20],
    ['aiContextSize', 4096],
    ['aiLoraAdapters', [{ filePath: '/path/to/adapter.gguf' }]],
  ]) {
    assert.throws(
      () => validateSettingsPatch({ [key]: value }),
      /Unknown settings key/,
      `${key} must no longer be writable into settings.json`
    );
  }
});

test('2026-08-31 LLM removal: aiEnabled SURVIVES — it is a plain preference, not LLM machinery', () => {
  assert.deepEqual(validateSettingsPatch({ aiEnabled: true }), { aiEnabled: true });
});

test('U7: validateSettingsPatch REJECTS aiAutoAnalyze — it was never allowlisted and has no reader', () => {
  assert.throws(
    () => validateSettingsPatch({ aiAutoAnalyze: true }),
    /Unknown settings key/
  );
});
