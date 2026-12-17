// Shared IPC-boundary validators. Extracted from electron/ipc-handlers.js so
// that every IPC handler module (electron/ipc-handlers.js and friends) uses the
// exact same rules. Also adds structural validators for account / settings
// payloads so malformed input can't reach the store layer.

const { validatePlatformKey, isAllowedPlatform, getBasePlatform } = require('../../src/shared/platforms');
const { BROWSER_SESSION_BASES } = require('./platform-constants');

// Bases whose `username` / `pageId` becomes an on-disk directory name under
// userData/<platform>-sessions/<handle>/. Only these fields need the strict
// path-safety rules; handles for API-only platforms (Spotify, Twitter, etc.)
// can legitimately be URLs or IDs containing path characters.
// DEEP-034: shares the canonical browser-session base set.
const SESSION_HANDLE_BASES = BROWSER_SESSION_BASES;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PLATFORM_RE = /^[a-z]+(?:_\d+)?$/;

// Length caps for user-supplied strings (characters, after NFC normalization).
const MAX_ACCOUNT_NAME = 200;
const MAX_PERSONA_NAME = 200;
const MAX_USERNAME = 200;
const MAX_URL = 2000;
const MAX_SETTINGS_STRING = 4000;
const MAX_ORG_NAME = 200; // S8 D2 — org identity display name (settings:org mini-route)

// S8 D2 — org accent must be a CSS-safe hex color (the shape theme.js's accent
// slot consumes), never an arbitrary string, so a malicious/garbled value can
// never ride into a `<style>`-adjacent custom property untransformed.
// 2026-09-27 optimize-16 w2c — mirrors electron/app-menu.js ZOOM_STEPS and
// ZOOM_MAP_MAX_ENTRIES (a test pins the parity; validate stays Electron-free).
const TEXT_ZOOM_STEPS = new Set([0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]);
const TEXT_ZOOM_MAX_DISPLAYS = 32;

const HEX_COLOR_RE = /^#[0-9a-fA-F]{3}$|^#[0-9a-fA-F]{6}$|^#[0-9a-fA-F]{8}$/;

// Reject ASCII control characters except \t, \n, \r. These are a frequent
// vector for corrupted pastes / malformed scraper output.
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

// Explicit allowlist of settings keys the renderer is permitted to write.
// Unknown keys are REJECTED — this blocks prototype-pollution attacks and
// prevents stale keys from accumulating in settings.json.
const ALLOWED_SETTINGS_KEYS = new Set([
  'apifyToken',
  'youtubeApiKey',
  'autoScrapeEnabled',
  'autoScrapeHour',
  // `aiEnabled` STAYS: it is a plain persisted user preference surfaced by the
  // workspace read model, not LLM machinery, and it predates the subsystem.
  'aiEnabled',
  // RETIRED 2026-08-31 (LLM removal): 'aiModel', 'aiGpuLayers', 'aiContextSize',
  // 'aiLoraAdapters'. Every reader lived in electron/ai/** — the llama-cpp
  // engine's model name, GPU-layer/context tuning, and LoRA adapter list. With
  // that subsystem deleted these keys have no reader, so they leave the
  // allowlist rather than remain a writable path into settings.json (the exact
  // hazard this allowlist exists to prevent). Same convention as the U7
  // 'aiRunOnBattery' tombstone above/below.
  // RETIRED 2026-08-27 (U7): 'aiRunOnBattery'. It was read by exactly one
  // module — `electron/ai/auto-analysis.js`, which retired with the owner's U7
  // ruling once engine findings reached the Today feed — so the key now has no
  // reader anywhere in the tree. Keeping it allowlisted would let the renderer
  // write a setting nothing consults, which is the "stale keys accumulating in
  // settings.json" this allowlist exists to prevent. Its sibling `aiAutoAnalyze`
  // was never on this list at all and died with the same file.
  'theme',
  // "What's new" changelog popup (1.5.2). The last app version whose release
  // notes this install has seen. Written once per update — by the modal's
  // dismiss, or silently on the first run that finds the key absent (a fresh
  // install must not be shown notes for a build it never ran). String-only
  // (see STRING_ONLY_KEYS below) so a number like 1.52 can never be stored as
  // a version. Compared, never rendered as HTML by the main process.
  'lastSeenVersion',
  'analyticsRetentionDays',
  'notificationsEnabled',
  // U20 (1.6) — show the menu-bar headline item (macOS). Absent = on.
  'menuBarEnabled',
  // 2026-09-27 optimize-16 W2 integration (u211): the menu bar's weekly
  // captures line (§5.9), read with `=== false`, writer Macs only.
  'menuBarCaptures',
  // 2026-09-27 optimize-16 w2c: View › Text size, remembered per display
  // (electron/app-menu.js). { [displayId]: zoom factor } — written by the main
  // process; allowlisted so a renderer round-trip of settings is not refused,
  // and shape-checked below.
  'textZoomByDisplay',
  'checkForUpdates',
  'uiTheme',
  'autoScrapePerArtist',
  // Creative analysis (local Gemma lab) — experimental.
  'creativeAnalysisEnabled',
  'creativeAnalysisAutoQueue',
  // Facebook exact-followers (Bug 6.5). Pages can use the Graph API path
  // via a Page Access Token; personal profiles fall back to a per-page
  // manual override.
  'facebookAccessToken',
  'facebookManualFollowers',
  // Google Sheets sync (Bug 6.6). Service-account JSON path on disk +
  // target spreadsheet ID, plus the auto-sync toggle.
  'sheetsServiceAccountJsonPath',
  'sheetsSpreadsheetId',
  'sheetsAutoSyncEnabled',
  // Twitch Helix API credentials. Client ID is non-secret (ships a default and
  // is readable by the renderer); Client Secret is redacted at the IPC boundary
  // (exposed only as hasTwitchClientSecret + twitchClientSecretSuffix).
  'twitchClientId',
  'twitchClientSecret',
  // W1 settings cluster — workspace identity + export defaults.
  // workspaceName: optional display name for the workspace (empty = clear to default).
  // workspaceTimezone: IANA tz string for display/report timestamps (empty = host local time).
  // exportDefaults: { reportFormat, ssFormat, ssRange } enum object (see EXPORT_FORMAT_INDEX).
  'workspaceName',
  'workspaceTimezone',
  'exportDefaults',
  // W2 — scraping accuracy toggles.
  // scrapingPreferExact: boolean (default true). When false the tier-comparison step
  //   in choosePreferredEntry is skipped, allowing a fresher rounded scrape to update
  //   the stored number even when an older exact value exists. The no-clobber guards
  //   (zero-followers, all-zero-engagement) remain active regardless.
  'scrapingPreferExact',
  // scrapingAlertDrop: boolean (default true). When false the ai:get-anomalies handler
  //   returns [] immediately — no anomaly cards appear on the dashboard.
  'scrapingAlertDrop',
  // scrapingFlagRounded: boolean (default false). When true the analytics:list-rounded
  //   channel returns unconfirmed rounded/og_likes entries for user review.
  'scrapingFlagRounded',
  // roundedConfirmed: { [accountId_platformKey]: boolean } — persisted "confirmed" marks
  //   for rounded-metric entries surfaced by the flag-rounded review queue. Same pattern
  //   as autoScrapePerArtist (flat object, compound-string keys, boolean values).
  'roundedConfirmed',
  // W6 scheduler cadence settings.
  // scrapingFrequency: 'daily'|'weekly'|'manual' (default 'weekly').
  //   'weekly' — fire once per week on the configured day (default: Sunday).
  //   'daily'  — fire every day at the configured hour (previous behavior).
  //   'manual' — never auto-fire; user controls scraping entirely.
  'scrapingFrequency',
  // scrapingDayOfWeek: 'sun'|'mon'|'tue'|'wed'|'thu'|'fri'|'sat' (default 'sun').
  //   Only meaningful when scrapingFrequency === 'weekly'.
  'scrapingDayOfWeek',
  // Capture window session scopes (per-artist browser sessions).
  // captureSessionScopes: { [accountId:platform]: 'artist' } — keyed by
  //   "<accountId>:<platform>" (both lowercased). Absent = 'shared' (default).
  //   'artist'  → isolated partition `persist:capture:<sanitized-accountId>`
  //   'shared'  → shared partition `persist:capture` (original behavior)
  // Keys are validated: UUID colon capture-platform-key.
  // Values are validated: 'shared'|'artist' only.
  'captureSessionScopes',
  // Team & Devices relay sync. Device identity is intentionally NOT here;
  // the team identity module owns teamDeviceId/teamDeviceLabel validation.
  'teamSyncEnabled',
  'teamAutoSyncEnabled',
  'teamLastSyncAt',
  // U2 (internal-alpha campaign §4-U2) — cloud v2 sync cadence. When true
  // (the default; an absent key reads as ON), a scrape-run completion fires
  // one coalesced v2:sync:runOnce. This is the ONE sanctioned edit to this
  // allowlist for the unit — syncInstallId and syncAdminWriterDeviceId
  // remain deliberately excluded per standing ruling R10 (see the comment
  // above ipc-contract.js's IDENTITY block and orchestrator.js line ~141).
  'syncAutoAfterScrape',
  // FU-SY-6 — THE IN-APP SYNC MASTER SWITCH. The whole v2 sync client, the
  // cloud session and the in-app identity surface refuse every live call unless
  // this is EXPLICITLY `true`. Absent reads as OFF, which is the opposite of the
  // `syncAutoAfterScrape` / `teamAutoSyncEnabled` idiom above and deliberately
  // so: those describe a cadence within a feature that is already on, this
  // decides whether the feature exists at all. Strictly boolean (see the
  // rejection below) — a truthy string must not be able to turn sync on.
  //
  // NO RENDERER TOGGLE SHIPS IN FU-SY-6. The key is allow-listed so the switch
  // is reachable at all; nothing in renderer/social/** writes it yet.
  'inappSyncEnabled',
  // 1.7 edition sync. `editionSync` turns the edition service on (default OFF; absent
  // = off, nothing runs). `observationDrain` re-enables the old ambient observation
  // drain alongside editions. Both strictly boolean (checked below).
  'editionSync',
  'observationDrain',
  // Release 18 — "Streaming captures on this Mac": the persisted per-install
  // CAPTURE switch (the team lock and publishing captures) when the environment
  // sets neither SA_* flag (electron/v2/sync/team-flags.js). Receiving the team's
  // editions does not depend on it. Machine-local (never transferable), read
  // once per launch, strictly boolean (checked below).
  // NOT listed, deliberately: 'teamStreamingCutoverAt', the team cutover state
  // that decides the evidence writer's base edition format. Only main sets it
  // (team-flags.markTeamCutoverDone); a renderer patch carrying it is refused.
  'teamCapture',
  // 1.8.4 (owner ruling 2026-11-20) — "This Mac is the team's collector": the
  // persisted per-install switch that lets an installed build run the existing
  // scheduled sweep (electron/collection-switch.js). Machine-local (never
  // transferable, never in an edition), read once per launch, strictly boolean
  // (checked below). The server's writer designation stays the authority: the
  // scheduler refuses a collector that is not the confirmed writer.
  'collectorMode',
  // 1.7 M4 — first-run Welcome. `welcomeDone` is set when the owner finishes or
  // skips the Welcome (it then never shows again); `openAtLogin` / `keepAwake`
  // are the two "keep this Mac running" switches (electron/app-presence.js).
  // All strictly boolean (checked in validateSettingsPatch below).
  'welcomeDone',
  'openAtLogin',
  'keepAwake',
  // 1.6 B5 — the Status screen's "When a row turns red" Mac notification
  // (electron/menubar/status-notify.js). Read `!== false`, so absent = ON;
  // strictly boolean (checked below) so a string "false" can never leave it on.
  'statusNotifyEnabled',
  // 1.6 B5 (owner 2026-09-30) — nightly automatic database backup, keep 14
  // (electron/backup-service.js). Read `!== false`, so absent = ON; strictly
  // boolean (checked below).
  'nightlyBackups',
]);

// ---------------------------------------------------------------------------
// W1 settings cluster — export format id↔index mapping.
//
// Renderer MUST use these canonical string ids when reading/writing exportDefaults.
// The index values are the array indices of REPORT_FORMATS / SS_FORMATS in the
// Export screen (renderer/social/screens/export/view.js).
//
//   REPORT_FORMATS = ['PDF', 'Web link', 'Excel']
//     'pdf'   → 0
//     'web'   → 1
//     'excel' → 2
//
//   SS_FORMATS = ['Excel', 'CSV', 'Google Sheets']
//     'excel'         → 0
//     'csv'           → 1
//     'google-sheets' → 2
//
//   ssRange valid values match the "Default range" option ids:
//     '4' | '6' | '12' | 'ytd'
// ---------------------------------------------------------------------------

const EXPORT_FORMAT_INDEX = Object.freeze({
  reportFormat: Object.freeze({ pdf: 0, web: 1, excel: 2 }),
  ssFormat:     Object.freeze({ excel: 0, csv: 1, 'google-sheets': 2 }),
});

const VALID_REPORT_FORMATS = new Set(Object.keys(EXPORT_FORMAT_INDEX.reportFormat));
const VALID_SS_FORMATS     = new Set(Object.keys(EXPORT_FORMAT_INDEX.ssFormat));
const VALID_SS_RANGES      = new Set(['4', '6', '12', 'ytd']);

// Module-level storage for the expected renderer URL (set at registration time).
let _expectedRendererUrl = null;

function setRendererUrl(url) {
  _expectedRendererUrl = url;
}

function validateAccountId(id) {
  if (typeof id !== 'string' || !UUID_RE.test(id)) {
    throw new Error('Invalid account ID');
  }
}

function validatePlatform(platform) {
  if (typeof platform !== 'string' || !PLATFORM_RE.test(platform) || !isAllowedPlatform(platform)) {
    throw new Error('Invalid platform name');
  }
}

// Validate a CONCRETE platform_key for a per-platform scrape cancel. Unlike
// validatePlatform (base-only), this accepts compound keys like `instagram_2`
// via validatePlatformKey (COMPOUND_RE + allowed base check). Cancellation is
// non-destructive (aborts matching in-flight scrapes + sweeps matching DB rows
// via parameterized SQL), so an unknown-but-well-formed key simply matches
// nothing — but we still reject malformed input at the boundary.
function validateCancelPlatform(platform) {
  validatePlatformKey(platform);
}

function validateSender(event) {
  // Explicit type check — an undefined senderFrame previously coalesced to ''
  // and relied on startsWith returning false; a defensive guard makes the
  // contract crystal clear and resists any future Electron API drift.
  const frame = event && event.senderFrame;
  const url = frame && frame.url;
  if (typeof url !== 'string' || !url.startsWith('file://')) {
    throw new Error('Blocked IPC from non-file origin');
  }
  // Block injections from subframes/iframes — only the main renderer frame is trusted.
  if (frame && frame.isMainFrame === false) {
    throw new Error('Blocked IPC from non-main frame');
  }
  // If main registered its renderer URL, ensure the sender is the same document
  // by comparing only the normalized pathname. A strict full-href compare is too
  // brittle: query strings, hash fragments, and percent-encoding/normalization
  // drift between Electron versions can spuriously trip it even for the real
  // renderer. The file:// origin + main-frame guards above already block the
  // actual spoofing threat (a different file loaded in a child window would
  // still differ by pathname). Wrapped in try/catch so a malformed URL can't
  // throw an opaque parse error here.
  if (_expectedRendererUrl) {
    // Parse the EXPECTED url first — if our own registered URL is unparseable we
    // skip the pathname check (the file:// + main-frame guards still stand). But
    // if the SENDER url is unparseable we fail CLOSED: an unparseable sender is
    // never the trusted renderer.
    let want = null;
    try {
      want = new URL(_expectedRendererUrl).pathname;
    } catch {
      want = null;
    }
    if (want != null) {
      let got;
      try {
        got = new URL(url).pathname;
      } catch {
        throw new Error('Blocked IPC from unexpected renderer URL');
      }
      if (got !== want) {
        throw new Error('Blocked IPC from unexpected renderer URL');
      }
    }
  }
}

function _normalizeUserString(value, { maxLength, fieldName }) {
  if (value == null) return value;
  if (typeof value !== 'string') throw new Error(`${fieldName} must be a string`);
  const normalized = value.normalize('NFC');
  if (normalized.length > maxLength) throw new Error(`${fieldName} exceeds ${maxLength} chars`);
  if (CONTROL_CHAR_RE.test(normalized)) throw new Error(`${fieldName} contains control characters`);
  return normalized;
}

// Any user-supplied value that will end up as a filesystem path segment
// (e.g. Instagram username, Facebook pageId) MUST be rejected if it contains
// path separators, traversal segments, a leading dot, or a null byte. These
// values become directory names under userData/<platform>-sessions/<handle>.
// A value like "../Library" would otherwise escape the intended sandbox.
function validateSessionHandle(value, fieldName) {
  if (typeof value !== 'string') throw new Error(`${fieldName} must be a string`);
  const v = value.normalize('NFC');
  if (!v) throw new Error(`${fieldName} is required`);
  if (v.length > MAX_USERNAME) throw new Error(`${fieldName} exceeds ${MAX_USERNAME} chars`);
  if (CONTROL_CHAR_RE.test(v)) throw new Error(`${fieldName} contains control characters`);
  if (/[\/\\]/.test(v)) throw new Error(`${fieldName} contains path separators`);
  if (v === '.' || v === '..' || v.split(/[\/\\]/).some((s) => s === '.' || s === '..')) {
    throw new Error(`${fieldName} contains traversal segments`);
  }
  if (v.startsWith('.')) throw new Error(`${fieldName} may not start with '.'`);
  if (/\s/.test(v[0]) || /\s/.test(v[v.length - 1])) {
    throw new Error(`${fieldName} may not have leading or trailing whitespace`);
  }
  return v;
}

/**
 * Validate an account payload from accounts:add / accounts:update before it
 * reaches the store. Throws on malformed input; returns a sanitized copy.
 */
function validateAccountPayload(payload) {
  if (!payload || typeof payload !== 'object') throw new Error('Invalid account payload');
  const out = { ...payload };

  if (out.id !== undefined) validateAccountId(out.id);
  out.name = _normalizeUserString(out.name || '', { maxLength: MAX_ACCOUNT_NAME, fieldName: 'name' });
  if (!out.name.trim()) throw new Error('Account name is required');

  const platforms = (out.platforms && typeof out.platforms === 'object') ? out.platforms : {};
  const cleanedPlatforms = {};
  for (const [key, cfg] of Object.entries(platforms)) {
    validatePlatformKey(key);
    if (!cfg || typeof cfg !== 'object') throw new Error(`Invalid platform config for ${key}`);
    const enabled = cfg.enabled === true;
    const sub = { enabled };
    // Fields that become filesystem path segments for browser session storage
    // (`username` for IG/TikTok, `pageId` for Facebook) are validated with the
    // stricter path-safe rules to prevent traversal via poisoned payloads.
    // For non-session platforms (Spotify, Twitter, SoundCloud, Bluesky) the
    // `username` field is a pure data value — it's legitimate to paste a URL
    // or an ID containing characters that would be unsafe as a filename, so
    // we use the regular string normalizer instead of the path-safe check.
    const base = getBasePlatform(key);
    const needsPathSafety = SESSION_HANDLE_BASES.has(base);
    if (cfg.username !== undefined) {
      if (cfg.username === '') {
        sub.username = '';
      } else if (needsPathSafety) {
        sub.username = validateSessionHandle(cfg.username, `${key}.username`);
      } else {
        sub.username = _normalizeUserString(cfg.username, { maxLength: MAX_USERNAME, fieldName: `${key}.username` });
      }
    }
    if (cfg.pageId !== undefined) {
      sub.pageId = cfg.pageId === '' ? '' : validateSessionHandle(cfg.pageId, `${key}.pageId`);
    }
    if (cfg.url !== undefined)      sub.url      = _normalizeUserString(cfg.url,      { maxLength: MAX_URL,      fieldName: `${key}.url` });
    // Preserve any other known fields verbatim but cap their string lengths.
    for (const [k, v] of Object.entries(cfg)) {
      if (k === 'enabled' || k === 'username' || k === 'url' || k === 'pageId') continue;
      if (typeof v === 'string') {
        sub[k] = _normalizeUserString(v, { maxLength: MAX_SETTINGS_STRING, fieldName: `${key}.${k}` });
      } else {
        sub[k] = v;
      }
    }
    cleanedPlatforms[key] = sub;
  }
  out.platforms = cleanedPlatforms;

  // Revision must be a finite non-negative integer if present (for optimistic-concurrency).
  if (out.revision !== undefined) {
    if (!Number.isInteger(out.revision) || out.revision < 0) throw new Error('Invalid account revision');
  }
  return out;
}

/**
 * Validate a partial settings patch. Returns a sanitized copy. Throws on
 * type errors / oversized strings / control characters / unknown keys.
 */
function validateSettingsPatch(patch) {
  if (!patch || typeof patch !== 'object') throw new Error('Invalid settings patch');

  // Block prototype pollution vectors before iterating — Object.entries won't
  // surface these inherited-property tricks but a direct hasOwnProperty check
  // catches payloads constructed via Object.defineProperty / JSON.parse tricks.
  const dangerous = ['__proto__', 'prototype', 'constructor'];
  for (const d of dangerous) {
    if (Object.prototype.hasOwnProperty.call(patch, d)) {
      throw new Error(`Forbidden settings key: ${d}`);
    }
  }

  const out = {};
  for (const [key, v] of Object.entries(patch)) {
    // Reject any key not in the explicit allowlist.
    if (!ALLOWED_SETTINGS_KEYS.has(key)) {
      throw new Error(`Unknown settings key: ${key}`);
    }

    // FU-SY-6 — the in-app sync master switch is STRICTLY boolean, checked here
    // rather than inside a type branch because the branches below would happily
    // accept `"true"` as a normalized string. The reader (`_inappSyncEnabled` in
    // electron/ipc-handlers.js) compares with `=== true`, so a string could not
    // switch sync on today; refusing it here means it can never start to.
    if (key === 'inappSyncEnabled' && typeof v !== 'boolean') {
      throw new Error('inappSyncEnabled must be a boolean');
    }
    // 1.7 M4 — Welcome flag and the two keep-running switches, strictly boolean.
    if ((key === 'welcomeDone' || key === 'openAtLogin' || key === 'keepAwake' || key === 'editionSync' || key === 'observationDrain' || key === 'teamCapture' || key === 'collectorMode') && typeof v !== 'boolean') {
      throw new Error(`${key} must be a boolean`);
    }
    if (key === 'statusNotifyEnabled' && typeof v !== 'boolean') {
      throw new Error('statusNotifyEnabled must be a boolean');
    }
    if (key === 'nightlyBackups' && typeof v !== 'boolean') {
      throw new Error('nightlyBackups must be a boolean');
    }
    // U20 (1.6) — the menu-bar switch is read with `=== false`, so a string
    // "false" would silently leave it on. Strictly boolean, same as above.
    if (key === 'menuBarEnabled' && typeof v !== 'boolean') {
      throw new Error('menuBarEnabled must be a boolean');
    }
    if (key === 'menuBarCaptures' && typeof v !== 'boolean') {
      throw new Error('menuBarCaptures must be a boolean');
    }
    // 2026-09-27 optimize-16 w2c: Text size per display. A flat object of
    // numeric display ids → one of the Text size steps (app-menu ZOOM_STEPS);
    // null clears. Anything else would be a zoom the menu cannot express.
    if (key === 'textZoomByDisplay' && v !== null) {
      if (typeof v !== 'object' || Array.isArray(v)) throw new Error('textZoomByDisplay must be an object');
      const entries = Object.entries(v);
      if (entries.length > TEXT_ZOOM_MAX_DISPLAYS) throw new Error('textZoomByDisplay has too many displays');
      for (const [dk, dv] of entries) {
        if (!/^-?\d{1,20}$/.test(dk)) throw new Error(`textZoomByDisplay key must be a display id: ${dk}`);
        if (typeof dv !== 'number' || !TEXT_ZOOM_STEPS.has(dv)) throw new Error(`textZoomByDisplay[${dk}] must be a Text size step`);
      }
    }

    if (typeof v === 'string') {
      out[key] = _normalizeUserString(v, { maxLength: MAX_SETTINGS_STRING, fieldName: `settings.${key}` });
      // Light plausibility check for API tokens — catches URLs / whitespace pastes.
      // Don't hard-match Apify's exact token format (it may change), just reject
      // obvious garbage so the user gets a useful error instead of silent 401s.
      if (key === 'apifyToken' && out[key].length > 0) {
        if (/\s/.test(out[key]) || /^https?:/i.test(out[key]) || out[key].length < 20) {
          throw new Error('apifyToken looks invalid — expected an apify_api_… token with no spaces or URL');
        }
      }
      // sheetsServiceAccountJsonPath is later fed to GoogleAuth({keyFile}) and
      // fs.readFileSync — require an absolute, traversal-free path so a
      // malicious renderer-side patch can't be used to read arbitrary files
      // via relative segments. Empty string (clearing the setting) stays valid.
      if (key === 'sheetsServiceAccountJsonPath' && out[key]) {
        const _path = require('path');
        if (!_path.isAbsolute(out[key]) || /(^|[\\/])\.\.([\\/]|$)/.test(out[key])) {
          throw new Error('sheetsServiceAccountJsonPath must be an absolute path with no ".." segments');
        }
      }
    } else if (v === null || typeof v === 'number' || typeof v === 'boolean') {
      // Keys that must always be strings — reject non-string values early.
      const STRING_ONLY_KEYS = new Set([
        'apifyToken',
        'youtubeApiKey',
        'facebookAccessToken',
        'sheetsServiceAccountJsonPath',
        'sheetsSpreadsheetId',
        'lastSeenVersion',
      ]);
      if (STRING_ONLY_KEYS.has(key)) {
        throw new Error(`Unsupported type for settings.${key}`);
      }
      // Defensive clamps for known numeric fields with strict ranges.
      if (key === 'autoScrapeHour') {
        if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error('autoScrapeHour must be a finite number');
        const clamped = Math.min(23, Math.max(0, Math.floor(v)));
        out[key] = clamped;
      } else {
        out[key] = v;
      }
    } else if (Array.isArray(v) || (v && typeof v === 'object')) {
      // The `aiLoraAdapters` special case was removed 2026-08-31 with the LLM
      // subsystem — the key is no longer allowlisted, so it can never reach here.
      {
        // Shallow copy; individual fields inside are caller's responsibility.
        // Reject deeply-nested blobs above a sanity cap to prevent oversized
        // payloads from rendering settings.json unparseable.
        const json = JSON.stringify(v);
        if (json.length > 200_000) throw new Error(`settings.${key} payload too large`);
        out[key] = v;
      }
    } else if (v === undefined) {
      // skip
    } else {
      throw new Error(`Unsupported type for settings.${key}`);
    }
  }
  // W6: validate scrapingFrequency when present — must be one of the three
  // allowed cadence strings.
  if ('scrapingFrequency' in out) {
    const VALID_FREQUENCIES = new Set(['daily', 'weekly', 'manual']);
    if (!VALID_FREQUENCIES.has(out.scrapingFrequency)) {
      throw new Error(`scrapingFrequency must be 'daily', 'weekly', or 'manual'; got: ${out.scrapingFrequency}`);
    }
  }
  // W6: validate scrapingDayOfWeek when present — must be a 3-letter day abbr.
  if ('scrapingDayOfWeek' in out) {
    const VALID_DAYS = new Set(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']);
    if (!VALID_DAYS.has(out.scrapingDayOfWeek)) {
      throw new Error(`scrapingDayOfWeek must be 'sun'|'mon'|'tue'|'wed'|'thu'|'fri'|'sat'; got: ${out.scrapingDayOfWeek}`);
    }
  }
  // Shape-validate autoScrapePerArtist when present
  if ('autoScrapePerArtist' in patch && patch.autoScrapePerArtist != null) {
    const pa = patch.autoScrapePerArtist;
    if (typeof pa !== 'object' || Array.isArray(pa)) throw new Error('autoScrapePerArtist must be an object');
    for (const [k, v] of Object.entries(pa)) {
      if (!UUID_RE.test(k)) throw new Error(`autoScrapePerArtist key must be a valid account ID: ${k}`);
      if (typeof v !== 'boolean') throw new Error(`autoScrapePerArtist[${k}] must be a boolean`);
    }
  }
  // Shape-validate facebookManualFollowers when present. Keys are FB page
  // identifiers (handles like `eliasthornemusic` or numeric IDs); values are
  // non-negative integers. The object is a sparse override map — pages
  // without an entry fall through to the scraper's DOM/Graph path.
  if ('facebookManualFollowers' in patch && patch.facebookManualFollowers != null) {
    const m = patch.facebookManualFollowers;
    if (typeof m !== 'object' || Array.isArray(m)) {
      throw new Error('facebookManualFollowers must be an object');
    }
    for (const [pageId, val] of Object.entries(m)) {
      if (typeof pageId !== 'string' || !pageId || pageId.length > MAX_USERNAME) {
        throw new Error(`facebookManualFollowers key invalid: ${pageId}`);
      }
      if (CONTROL_CHAR_RE.test(pageId) || /[/\\]/.test(pageId)) {
        throw new Error(`facebookManualFollowers key contains unsafe characters: ${pageId}`);
      }
      if (typeof val !== 'number' || !Number.isFinite(val) || val < 0 || !Number.isInteger(val)) {
        throw new Error(`facebookManualFollowers[${pageId}] must be a non-negative integer`);
      }
    }
  }
  // Shape-validate uiTheme when present
  if ('uiTheme' in patch && patch.uiTheme != null) {
    const t = patch.uiTheme;
    if (typeof t !== 'object' || Array.isArray(t)) throw new Error('uiTheme must be an object');
    const VALID_MODES       = new Set(['dark', 'light', 'system']);
    const VALID_PRESETS     = new Set(['cyan', 'indigo', 'emerald', 'amber', 'magenta', 'mono', 'contrast', 'custom']);
    const VALID_CARD_STYLES = new Set(['flat', 'outlined', 'glass']);
    if (t.mode      !== undefined && !VALID_MODES.has(t.mode))            throw new Error('uiTheme.mode invalid');
    if (t.preset    !== undefined && !VALID_PRESETS.has(t.preset))        throw new Error('uiTheme.preset invalid');
    if (t.cardStyle !== undefined && !VALID_CARD_STYLES.has(t.cardStyle)) throw new Error('uiTheme.cardStyle invalid');
    if (t.customHue !== undefined && t.customHue !== null) {
      if (typeof t.customHue !== 'number' || t.customHue < 0 || t.customHue > 360) throw new Error('uiTheme.customHue must be 0–360');
    }
    if (t.customChroma !== undefined && t.customChroma !== null) {
      if (typeof t.customChroma !== 'number' || t.customChroma < 0 || t.customChroma > 0.2) throw new Error('uiTheme.customChroma must be 0–0.2');
    }
  }

  // Shape-validate workspaceName when present.
  // An empty string is allowed (clears back to default display name).
  // Non-empty values are NFC-normalized, length-capped, and control-char checked.
  if ('workspaceName' in patch) {
    const wn = patch.workspaceName;
    if (wn !== null && wn !== undefined) {
      if (typeof wn !== 'string') throw new Error('workspaceName must be a string');
      const norm = wn.normalize('NFC');
      if (norm.length > 200) throw new Error('workspaceName exceeds 200 chars');
      if (CONTROL_CHAR_RE.test(norm)) throw new Error('workspaceName contains control characters');
      // Overwrite the generic string normalization that already ran above with the
      // trimmed+NFC version so leading/trailing whitespace is not stored.
      out.workspaceName = norm;
    }
  }

  // Shape-validate workspaceTimezone when present.
  // An empty string is allowed (means "use host local time").
  // A non-empty value MUST be a valid IANA time zone; validated by constructing an
  // Intl.DateTimeFormat — an invalid zone throws a RangeError.
  if ('workspaceTimezone' in patch) {
    const wtz = patch.workspaceTimezone;
    if (wtz !== null && wtz !== undefined) {
      if (typeof wtz !== 'string') throw new Error('workspaceTimezone must be a string');
      const norm = wtz.normalize('NFC');
      if (norm.length > 200) throw new Error('workspaceTimezone exceeds 200 chars');
      if (CONTROL_CHAR_RE.test(norm)) throw new Error('workspaceTimezone contains control characters');
      if (norm.length > 0) {
        try {
          // eslint-disable-next-line no-new
          new Intl.DateTimeFormat(undefined, { timeZone: norm });
        } catch (_) {
          throw new Error(`workspaceTimezone is not a valid IANA time zone: ${norm}`);
        }
      }
      out.workspaceTimezone = norm;
    }
  }

  // Shape-validate exportDefaults when present.
  // Accepted sub-keys: reportFormat, ssFormat, ssRange. Unknown sub-keys are rejected.
  // A patch sets the whole exportDefaults object (shallow top-level merge in the store).
  // Absent sub-keys within the object are fine — they leave the stored value unchanged.
  if ('exportDefaults' in patch && patch.exportDefaults != null) {
    const ed = patch.exportDefaults;
    if (typeof ed !== 'object' || Array.isArray(ed)) {
      throw new Error('exportDefaults must be an object');
    }
    const ALLOWED_EXPORT_KEYS = new Set(['reportFormat', 'ssFormat', 'ssRange']);
    for (const k of Object.keys(ed)) {
      if (!ALLOWED_EXPORT_KEYS.has(k)) {
        throw new Error(`exportDefaults: unknown sub-key "${k}"`);
      }
    }
    if (ed.reportFormat !== undefined) {
      if (!VALID_REPORT_FORMATS.has(ed.reportFormat)) {
        throw new Error(`exportDefaults.reportFormat must be one of: ${[...VALID_REPORT_FORMATS].join(', ')}`);
      }
    }
    if (ed.ssFormat !== undefined) {
      if (!VALID_SS_FORMATS.has(ed.ssFormat)) {
        throw new Error(`exportDefaults.ssFormat must be one of: ${[...VALID_SS_FORMATS].join(', ')}`);
      }
    }
    if (ed.ssRange !== undefined) {
      if (!VALID_SS_RANGES.has(ed.ssRange)) {
        throw new Error(`exportDefaults.ssRange must be one of: ${[...VALID_SS_RANGES].join(', ')}`);
      }
    }
    // Store a clean shallow copy with only the known sub-keys.
    const cleanEd = {};
    if (ed.reportFormat !== undefined) cleanEd.reportFormat = ed.reportFormat;
    if (ed.ssFormat     !== undefined) cleanEd.ssFormat     = ed.ssFormat;
    if (ed.ssRange      !== undefined) cleanEd.ssRange      = ed.ssRange;
    out.exportDefaults = cleanEd;
  }

  // Shape-validate scrapingPreferExact when present. Must be boolean or absent.
  if ('scrapingPreferExact' in patch && patch.scrapingPreferExact != null) {
    if (typeof patch.scrapingPreferExact !== 'boolean') {
      throw new Error('scrapingPreferExact must be a boolean');
    }
  }

  // Shape-validate scrapingAlertDrop when present. Must be boolean or absent.
  if ('scrapingAlertDrop' in patch && patch.scrapingAlertDrop != null) {
    if (typeof patch.scrapingAlertDrop !== 'boolean') {
      throw new Error('scrapingAlertDrop must be a boolean');
    }
  }

  // Shape-validate scrapingFlagRounded when present. Must be boolean or absent.
  if ('scrapingFlagRounded' in patch && patch.scrapingFlagRounded != null) {
    if (typeof patch.scrapingFlagRounded !== 'boolean') {
      throw new Error('scrapingFlagRounded must be a boolean');
    }
  }

  // Shape-validate roundedConfirmed when present. Keys are compound strings
  // (<accountId>_<platformKey> or similar); values must be booleans.
  if ('roundedConfirmed' in patch && patch.roundedConfirmed != null) {
    const rc = patch.roundedConfirmed;
    if (typeof rc !== 'object' || Array.isArray(rc)) {
      throw new Error('roundedConfirmed must be an object');
    }
    for (const [k, v] of Object.entries(rc)) {
      if (typeof k !== 'string' || !k || k.length > 300) {
        throw new Error(`roundedConfirmed key invalid: ${k}`);
      }
      if (CONTROL_CHAR_RE.test(k) || /[/\\]/.test(k)) {
        throw new Error(`roundedConfirmed key contains unsafe characters: ${k}`);
      }
      if (typeof v !== 'boolean') {
        throw new Error(`roundedConfirmed[${k}] must be a boolean`);
      }
    }
  }

  // Shape-validate captureSessionScopes when present. Keys are
  // "<accountId>:<platformKey>" — both segments validated for safety.
  // Values must be exactly 'shared' or 'artist'.
  if ('captureSessionScopes' in patch && patch.captureSessionScopes != null) {
    const css = patch.captureSessionScopes;
    if (typeof css !== 'object' || Array.isArray(css)) {
      throw new Error('captureSessionScopes must be an object');
    }
    const VALID_SCOPE_VALUES = new Set(['shared', 'artist']);
    for (const [k, v] of Object.entries(css)) {
      if (typeof k !== 'string' || !k || k.length > 600) {
        throw new Error(`captureSessionScopes key invalid: ${k}`);
      }
      if (CONTROL_CHAR_RE.test(k) || /[/\\]/.test(k)) {
        throw new Error(`captureSessionScopes key contains unsafe characters: ${k}`);
      }
      // Key must be "<uuid>:<capturePlatformKey>". Validate each segment.
      const colonIdx = k.indexOf(':');
      if (colonIdx < 0) {
        throw new Error(`captureSessionScopes key must be "<accountId>:<platform>": ${k}`);
      }
      const accountIdPart = k.slice(0, colonIdx);
      const platformPart = k.slice(colonIdx + 1);
      if (!UUID_RE.test(accountIdPart)) {
        throw new Error(`captureSessionScopes key has invalid accountId segment: ${accountIdPart}`);
      }
      // Import lazily so this file stays testable without the full electron env.
      const _captureKeysList = (() => {
        try {
          const { PLATFORM_KEYS } = require('../capture/contract');
          return Array.isArray(PLATFORM_KEYS) ? PLATFORM_KEYS : (PLATFORM_KEYS ? [...PLATFORM_KEYS] : null);
        } catch (_) { return null; }
      })();
      if (_captureKeysList) {
        if (!_captureKeysList.includes(platformPart)) {
          throw new Error(`captureSessionScopes key has invalid platform segment: ${platformPart}`);
        }
      } else if (!/^[a-z]+$/.test(platformPart)) {
        throw new Error(`captureSessionScopes key has invalid platform segment: ${platformPart}`);
      }
      if (!VALID_SCOPE_VALUES.has(v)) {
        throw new Error(`captureSessionScopes["${k}"] must be 'shared' or 'artist'; got: ${v}`);
      }
    }
    // Store a clean copy (shallow object copy).
    out.captureSessionScopes = { ...css };
  }

  return out;
}

// Max length for a pasted credential identifier (asset/IG-user/page id). These
// are platform numeric/opaque ids, never long free text.
const MAX_CONNECTION_ID = 200;
// Max length for a pasted System User token. Meta tokens are long but bounded.
const MAX_CONNECTION_TOKEN = 1000;
const _CONNECTION_PROTO_KEYS = ['__proto__', 'prototype', 'constructor'];

// Validate one credential identifier (igUserId / pageId / assetId) that crosses
// IPC into connections:meta:save. These become object KEYS / values in the
// safeStorage secret-store, so they MUST be control-char-free, length-bounded,
// path-safe, and — for keys — free of prototype-pollution names.
function _validateConnectionId(value, fieldName, { isKey = false } = {}) {
  if (typeof value !== 'string') throw new Error(`${fieldName} must be a string`);
  const v = value.normalize('NFC');
  if (!v) throw new Error(`${fieldName} is required`);
  if (v.length > MAX_CONNECTION_ID) throw new Error(`${fieldName} exceeds ${MAX_CONNECTION_ID} chars`);
  if (CONTROL_CHAR_RE.test(v)) throw new Error(`${fieldName} contains control characters`);
  if (/[\/\\]/.test(v)) throw new Error(`${fieldName} contains path separators`);
  if (v === '.' || v === '..' || v.includes('..')) throw new Error(`${fieldName} contains traversal segments`);
  if (isKey && _CONNECTION_PROTO_KEYS.includes(v)) {
    throw new Error(`${fieldName} may not be "${v}"`);
  }
  return v;
}

/**
 * Validate the payload pasted into `connections:meta:save` before it reaches the
 * safeStorage secret-store (TRACK-B §2.2 M5). The Meta System User token and the
 * asset/user/page ids are attacker-or-paste-controlled and MUST be validated
 * like every other IPC payload. `assetId` becomes an object KEY in the
 * secret-store (`meta:{'<assetId>':{...}}`), so it additionally rejects the
 * prototype-pollution key family (mirrors the settings-key guard above).
 *
 * @param {{ assetId:string, igUserId?:string, pageId?:string, token:string }} payload
 * @returns {{ assetId:string, igUserId:string|null, pageId:string|null, token:string }} sanitized copy
 */
function validateConnectionsMetaSave(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid connections meta payload');
  }
  // Block prototype-pollution vectors on the payload object itself before reading.
  for (const d of _CONNECTION_PROTO_KEYS) {
    if (Object.prototype.hasOwnProperty.call(payload, d)) {
      throw new Error(`Forbidden connections key: ${d}`);
    }
  }

  // assetId — the secret-store object key. Required, key-safe.
  const assetId = _validateConnectionId(payload.assetId, 'assetId', { isKey: true });

  // igUserId / pageId — optional id values (at least one expected in practice,
  // but shape validation does not mandate which; the handler decides).
  let igUserId = null;
  if (payload.igUserId != null && payload.igUserId !== '') {
    igUserId = _validateConnectionId(payload.igUserId, 'igUserId');
  }
  let pageId = null;
  if (payload.pageId != null && payload.pageId !== '') {
    pageId = _validateConnectionId(payload.pageId, 'pageId');
  }

  // accountId — OPTIONAL artist-account linkage (WU-B11 completion). When the
  // renderer sends the active artist's account UUID, the handler persists it in
  // the entry so scraper-runner can resolve this asset for that artist's scrapes.
  let accountId = null;
  if (payload.accountId != null && payload.accountId !== '') {
    accountId = _validateConnectionId(payload.accountId, 'accountId', { isKey: true });
  }

  // token — plausibility check: a string, bounded length, no whitespace /
  // URL / control chars (an opaque token).
  const tok = payload.token;
  if (typeof tok !== 'string') throw new Error('token must be a string');
  if (!tok) throw new Error('token is required');
  if (tok.length > MAX_CONNECTION_TOKEN) throw new Error('token too long');
  if (/\s/.test(tok) || /^https?:/i.test(tok) || CONTROL_CHAR_RE.test(tok)) {
    throw new Error('token looks invalid — expected an opaque token with no spaces or URL');
  }

  return { assetId, igUserId, pageId, accountId, token: tok };
}

// Max length for an OAuth client ID or client secret. These are app-wide
// credentials (SoundCloud/Spotify) stored in the secret-store; they are
// shorter than System-User tokens but still bounded against oversized pastes.
const MAX_CLIENT_ID = 300;
const MAX_CLIENT_SECRET = 500;

/**
 * Validate the payload passed to `connections:client:save` — the channel that
 * writes app-wide client_credentials (clientId + clientSecret) for SoundCloud
 * and Spotify into the secret-store. NEVER settings.json (TRACK-B §2.1).
 *
 * Mirroring the rules from validateConnectionsMetaSave (TRACK-B §2.2 M5):
 *   - `platform` must be a recognised app-wide platform ('soundcloud'|'spotify').
 *   - `clientId` / `clientSecret` must be control-char-free, length-bounded,
 *     path-safe, and free of prototype-pollution names.
 *   - No whitespace, URL, or control characters in the credential values.
 *
 * @param {{ platform: string, clientId: string, clientSecret: string }} payload
 * @returns {{ platform: string, clientId: string, clientSecret: string }} sanitized copy
 */
// Extend client:save to accept meta (App ID/Secret for OAuth dev app) and
// tiktok (client_key/client_secret for Login Kit sandbox app).
const CLIENT_CRED_PLATFORMS = new Set(['soundcloud', 'spotify', 'meta', 'tiktok']);

function validateConnectionsClientSave(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid connections client payload');
  }
  // Block prototype-pollution vectors on the payload object itself.
  for (const d of _CONNECTION_PROTO_KEYS) {
    if (Object.prototype.hasOwnProperty.call(payload, d)) {
      throw new Error(`Forbidden connections key: ${d}`);
    }
  }

  // platform — must be a recognised app-wide client_credentials platform.
  // CONN-4: the Connections Meta cards are rendered per sub-platform
  // ('instagram' / 'facebook') and their "Save app credentials" button sends
  // that sub-platform key — canonicalize both to the shared 'meta' namespace
  // (one Meta dev app covers both, exactly as the panel copy promises).
  // Without this the save was ALWAYS rejected and the App ID/Secret the user
  // pasted never persisted.
  //
  // CK-1 FIX 2: a LINKED/suffixed account (instagram_2, facebook_2, tiktok_2,
  // ...) sends its own compound platform_key as the card's platform — strip
  // the `_\d+` suffix BEFORE canonicalizing/allowlisting (mirrors the
  // renderer's own strip in connections-adapter.js's dtoToCardVM), so a
  // second linked account's credential save is not rejected with
  // "platform must be one of: ..." before OAuth even starts. Client
  // credentials are app-wide/shared regardless of which suffixed card saved
  // them, so the suffix carries no separate identity here.
  let platform = payload.platform;
  if (typeof platform !== 'string' || !platform) {
    throw new Error('platform is required');
  }
  platform = platform.replace(/_\d+$/, '');
  if (platform === 'instagram' || platform === 'facebook') platform = 'meta';
  if (!CLIENT_CRED_PLATFORMS.has(platform)) {
    throw new Error(`platform must be one of: ${[...CLIENT_CRED_PLATFORMS].join(', ')}`);
  }

  // clientId — opaque string, control-char-free, length-bounded.
  const cid = payload.clientId;
  if (typeof cid !== 'string') throw new Error('clientId must be a string');
  if (!cid) throw new Error('clientId is required');
  if (cid.length > MAX_CLIENT_ID) throw new Error(`clientId exceeds ${MAX_CLIENT_ID} chars`);
  if (CONTROL_CHAR_RE.test(cid)) throw new Error('clientId contains control characters');
  if (/\s/.test(cid)) throw new Error('clientId contains whitespace');
  if (_CONNECTION_PROTO_KEYS.includes(cid)) throw new Error(`clientId may not be "${cid}"`);

  // clientSecret — opaque string, control-char-free, length-bounded.
  const cs = payload.clientSecret;
  if (typeof cs !== 'string') throw new Error('clientSecret must be a string');
  if (!cs) throw new Error('clientSecret is required');
  if (cs.length > MAX_CLIENT_SECRET) throw new Error(`clientSecret exceeds ${MAX_CLIENT_SECRET} chars`);
  if (CONTROL_CHAR_RE.test(cs)) throw new Error('clientSecret contains control characters');
  if (/\s/.test(cs)) throw new Error('clientSecret contains whitespace');

  return { platform, clientId: cid, clientSecret: cs };
}

// Valid Meta sub-platforms for OAuth (instagram/facebook only — not generic
// Meta Business Manager platforms that aren't yet on the Phase C path).
const META_OAUTH_PLATFORMS = new Set(['facebook', 'instagram']);

/**
 * Validate the payload for `connections:meta:oauth:start`.
 * Rejects prototype-pollution keys, requires platform ∈ {facebook,instagram}
 * (a linked/suffixed card key like "instagram_2" is stripped to its base
 * before the check — see CK-1 FIX 2), accountId via _validateConnectionId
 * (isKey).
 *
 * @param {{ platform: string, accountId: string }} payload
 * @returns {{ platform: string, accountId: string }}
 */
function validateMetaOauthStart(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid meta oauth start payload');
  }
  for (const d of _CONNECTION_PROTO_KEYS) {
    if (Object.prototype.hasOwnProperty.call(payload, d)) {
      throw new Error(`Forbidden connections key: ${d}`);
    }
  }
  // CK-1 FIX 2: strip a linked-account suffix (instagram_2 → instagram)
  // before the allowlist check — downstream meta/oauth.js startFlow() keys
  // its Facebook-vs-Instagram scope selection off this base value, so the
  // RETURNED platform must be the stripped base, not the raw suffixed key.
  let platform = payload.platform;
  if (typeof platform === 'string') platform = platform.replace(/_\d+$/, '');
  if (typeof platform !== 'string' || !META_OAUTH_PLATFORMS.has(platform)) {
    throw new Error('platform must be "facebook" or "instagram"');
  }
  const accountId = _validateConnectionId(payload.accountId, 'accountId', { isKey: true });
  return { platform, accountId };
}

/**
 * Validate the payload for `connections:meta:oauth:save`.
 * Requires flowId (key-safe opaque id), pageId, accountId.
 *
 * @param {{ flowId: string, pageId: string, accountId: string }} payload
 * @returns {{ flowId: string, pageId: string, accountId: string }}
 */
function validateMetaOauthSave(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid meta oauth save payload');
  }
  for (const d of _CONNECTION_PROTO_KEYS) {
    if (Object.prototype.hasOwnProperty.call(payload, d)) {
      throw new Error(`Forbidden connections key: ${d}`);
    }
  }
  const flowId = _validateConnectionId(payload.flowId, 'flowId', { isKey: true });
  const pageId = _validateConnectionId(payload.pageId, 'pageId', { isKey: true });
  const accountId = _validateConnectionId(payload.accountId, 'accountId', { isKey: true });
  return { flowId, pageId, accountId };
}

/**
 * Validate the payload for `connections:tiktok:oauth:start`.
 * Requires accountId; optional fixedPort (1–65535 integer).
 *
 * @param {{ accountId: string, fixedPort?: number }} payload
 * @returns {{ accountId: string, fixedPort?: number }}
 */
function validateTiktokOauthStart(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid tiktok oauth start payload');
  }
  for (const d of _CONNECTION_PROTO_KEYS) {
    if (Object.prototype.hasOwnProperty.call(payload, d)) {
      throw new Error(`Forbidden connections key: ${d}`);
    }
  }
  const accountId = _validateConnectionId(payload.accountId, 'accountId', { isKey: true });
  const out = { accountId };
  if (payload.fixedPort !== undefined && payload.fixedPort !== null) {
    if (!Number.isInteger(payload.fixedPort) || payload.fixedPort < 1 || payload.fixedPort > 65535) {
      throw new Error('fixedPort must be an integer 1–65535');
    }
    out.fixedPort = payload.fixedPort;
  }
  // Linked accounts (2026-09-01): the card's own platform_key ('tiktok' or a
  // suffixed 'tiktok_2' — one artist's second TikTok persona). Persisted on
  // the credential entry so api-identity can hand EACH account its own
  // open_id instead of refusing to dispatch when an artist has two. Optional
  // for backward compatibility; anything but the exact grammar is rejected.
  if (payload.platformKey !== undefined && payload.platformKey !== null) {
    if (typeof payload.platformKey !== 'string' || !/^tiktok(_\d+)?$/.test(payload.platformKey)) {
      throw new Error('platformKey must be "tiktok" or "tiktok_<n>"');
    }
    out.platformKey = payload.platformKey;
  }
  return out;
}

/**
 * Validate the payload for `connections:tiktok:oauth:complete` and
 * `connections:tiktok:oauth:cancel` / `connections:meta:oauth:cancel` /
 * `connections:meta:oauth:pages` — all require exactly a flowId.
 *
 * @param {{ flowId: string }} payload
 * @returns {{ flowId: string }}
 */
function validateOauthFlowId(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid oauth flow payload');
  }
  for (const d of _CONNECTION_PROTO_KEYS) {
    if (Object.prototype.hasOwnProperty.call(payload, d)) {
      throw new Error(`Forbidden connections key: ${d}`);
    }
  }
  const flowId = _validateConnectionId(payload.flowId, 'flowId', { isKey: true });
  return { flowId };
}

const VALID_POST_HISTORY_SORTS = new Set(['recent', 'oldest', 'mostLikes', 'mostViews', 'topEngagement']);

// Validates and normalises opts for v2:postHistory:load. Returns a clean opts object.
function validatePostHistoryOpts(opts) {
  if (opts == null) return {};
  if (typeof opts !== 'object' || Array.isArray(opts)) throw new Error('Invalid postHistory opts');
  const out = {};
  // platform filter: a single string (back-compat) OR an array of platform keys
  // (multi-select). Each element is validated with the SAME per-platform rules
  // (validatePlatform → regex + isAllowedPlatform); the array is capped to keep
  // the downstream IN (...) bounded. An empty array = "show all" and is forwarded
  // as-is (the read model emits no clause for it).
  if (opts.platform !== undefined) {
    if (Array.isArray(opts.platform)) {
      if (opts.platform.length > 20) throw new Error('Too many platforms');
      for (const p of opts.platform) {
        if (typeof p !== 'string') throw new Error('Invalid platform name');
        validatePlatform(p);
      }
      out.platform = opts.platform.slice();
    } else {
      validatePlatform(opts.platform);
      out.platform = opts.platform;
    }
  }
  if (opts.limit !== undefined) {
    if (!Number.isInteger(opts.limit) || opts.limit < 1 || opts.limit > 500) throw new Error('Invalid limit');
    out.limit = opts.limit;
  }
  if (opts.offset !== undefined) {
    if (!Number.isInteger(opts.offset) || opts.offset < 0) throw new Error('Invalid offset');
    out.offset = opts.offset;
  }
  if (opts.sort !== undefined) {
    if (!VALID_POST_HISTORY_SORTS.has(opts.sort)) throw new Error('Invalid sort');
    out.sort = opts.sort;
  }
  // 3.5 rewrite (Stage 5): optional post-type filter. A short alphanumeric token
  // matched case-insensitively against post_type ('reel'|'video'|'post'|'image'…).
  // null/''/'all' = no type filter. Reject anything that isn't a safe short token
  // so the LIKE/equality stays injection-proof (it's parameterized anyway).
  if (opts.type !== undefined && opts.type !== null && opts.type !== '' && opts.type !== 'all') {
    if (typeof opts.type !== 'string' || !/^[a-zA-Z0-9_-]{1,32}$/.test(opts.type)) {
      throw new Error('Invalid post type');
    }
    out.type = opts.type;
  }
  // 3.5 rewrite (Stage 5): optional date-range window (days). Positive integer;
  // 0 / null / 'all' = no lower bound. Mirrors validateTrendsOpts.rangeDays.
  if (opts.rangeDays !== undefined) {
    const v = opts.rangeDays;
    if (v === 'all' || v === null || v === 0) {
      // no lower bound — omit
    } else if (Number.isInteger(v) && v > 0 && v <= 36500) {
      out.rangeDays = v;
    } else {
      throw new Error('Invalid postHistory rangeDays');
    }
  }
  // 3.5 rewrite (Stage 3a): optional persona filter. null/absent = "All
  // personas" = the current artist-total behavior. A present value is an opaque
  // persona id (same rules as a release id) that the read model resolves to the
  // persona's enabled platform_keys.
  const personaId = _normalizePersonaId(opts.personaId);
  if (personaId != null) out.personaId = personaId;
  // W4: optional as-of-date upper bound on published_at. null/absent = no cap.
  const asOfDate = validateAsOfDate(opts.asOfDate);
  if (asOfDate != null) out.asOfDate = asOfDate;
  // W4 compare-to: optional start-date inclusive lower bound on published_at.
  // Used by the Trends compare overlay to fetch a precise prior window
  // [startDate, asOfDate] rather than a wall-clock-relative rangeDays window.
  // null/absent = no explicit lower bound (rangeDays still applies if set).
  const startDate = validateAsOfDate(opts.startDate);
  if (startDate != null) out.startDate = startDate;
  // 3.5 rewrite: optional free-text search over caption/title/description. A
  // non-string is rejected; a string is trimmed and (when non-empty) forwarded
  // as out.q. Empty/whitespace-only collapses to no filter (omitted). Capped
  // defensively at 200 chars so an absurdly long query can't bloat the LIKE.
  // Mirrors the trimming the adapter (sanitizeOpts) and read model already do;
  // the read model applies the parameterized, wildcard-escaped LIKE clause.
  if (opts.q !== undefined && opts.q !== null) {
    if (typeof opts.q !== 'string') throw new Error('Invalid postHistory q');
    const q = opts.q.trim().slice(0, 200);
    if (q) out.q = q;
  }
  // 1.6-C: optional opt-in for each row's day-collapsed capture history. Boolean
  // only; `true` is forwarded, `false`/null/absent collapse to the default (no
  // history query, no `history` key on rows) and are omitted like other defaults.
  if (opts.withHistory !== undefined && opts.withHistory !== null) {
    if (typeof opts.withHistory !== 'boolean') throw new Error('Invalid postHistory withHistory');
    if (opts.withHistory) out.withHistory = true;
  }
  // 1.9 D Content Task 10 (read only): opt-in list of the posts marked removed
  // (deleted_at set). Boolean only; `true` is forwarded, `false`/null/absent
  // collapse to the default (live posts) and are omitted.
  if (opts.removed !== undefined && opts.removed !== null) {
    if (typeof opts.removed !== 'boolean') throw new Error('Invalid postHistory removed');
    if (opts.removed) out.removed = true;
  }
  return out;
}

// validateYearMonth / validateCalendarOpts removed (P6-Z) — both were used
// exclusively by the v2:calendar:load handler, itself removed because the
// Calendar screen was retired at S3-T4 (Timeline replaced it) and had zero
// remaining renderer callers.

const VALID_COHORT_GROUP_BY = new Set(['week', 'month']);

// Validates and normalises opts for v2:content:cohortTrajectories (S6-C1).
// Returns a clean opts object { range?, groupBy?, personaId? }.
//   range   — positive integer days, publish-window lookback (mirrors
//             postHistory's rangeDays rules). 0/null/'all'/absent = no lower
//             bound (all-time).
//   groupBy — 'week' (default) | 'month'. Anything else throws.
//   personaId — optional opaque id; same rules as the other social read
//             models (_normalizePersonaId).
function validateCohortTrajectoriesOpts(opts) {
  if (opts == null) return {};
  if (typeof opts !== 'object' || Array.isArray(opts)) throw new Error('Invalid cohortTrajectories opts');
  const out = {};
  if (opts.range !== undefined) {
    const v = opts.range;
    if (v === 'all' || v === null || v === 0) {
      // no lower bound — omit
    } else if (Number.isInteger(v) && v > 0 && v <= 36500) {
      out.range = v;
    } else {
      throw new Error('Invalid cohortTrajectories range');
    }
  }
  if (opts.groupBy !== undefined && opts.groupBy !== null) {
    if (!VALID_COHORT_GROUP_BY.has(opts.groupBy)) throw new Error('Invalid cohortTrajectories groupBy');
    out.groupBy = opts.groupBy;
  }
  const personaId = _normalizePersonaId(opts.personaId);
  if (personaId != null) out.personaId = personaId;
  return out;
}

// Validates and normalises opts for data:history (trends read model).
// rangeDays may be a positive integer (window length anchored on the latest
// snapshot date) or 0 / 'all' / null for "no lower bound". Anything else
// throws so a malformed renderer call fails fast instead of returning
// confusingly empty data.
const VALID_COMPARE_PERIODS = new Set(['off', 'previous-period', 'previous-year']);

function validateTrendsOpts(opts) {
  if (opts == null) return {};
  if (typeof opts !== 'object' || Array.isArray(opts)) throw new Error('Invalid trends opts');
  const out = {};
  if (opts.rangeDays !== undefined) {
    const v = opts.rangeDays;
    if (v === 'all' || v === null) {
      out.rangeDays = 0;
    } else if (Number.isInteger(v) && v >= 0 && v <= 36500) {
      out.rangeDays = v;
    } else {
      throw new Error('Invalid trends rangeDays');
    }
  }
  // 3.5 rewrite (Stage 3a): optional persona filter — see validatePostHistoryOpts.
  const personaId = _normalizePersonaId(opts.personaId);
  if (personaId != null) out.personaId = personaId;
  // W4: optional compare-to period. 'off' (default) = no compare window.
  // 'previous-period' = shift the window back by rangeDays days.
  // 'previous-year' = shift back 365 days. Anything else throws.
  if (opts.comparePeriod !== undefined && opts.comparePeriod !== null && opts.comparePeriod !== 'off') {
    if (!VALID_COMPARE_PERIODS.has(opts.comparePeriod)) {
      throw new Error('Invalid trends comparePeriod');
    }
    out.comparePeriod = opts.comparePeriod;
  }
  return out;
}

// Validates and normalises opts for v2:trendsHub:load (3.6 cross-domain hub).
// Returns a clean opts object { personaId?, rangeDays?, group? }.
//   rangeDays — same rules as validateTrendsOpts (0/'all'/null = no lower bound).
//   group     — 'daily' | 'weekly' | 'monthly' bucket size; absent = read-model
//               default ('daily'). Anything else throws so a malformed renderer
//               call fails fast instead of silently mis-bucketing.
//   personaId — optional opaque id; scopes SOCIAL metrics only (the read model
//               keeps streaming/playlisting artist-level).
const VALID_HUB_GROUPS = new Set(['daily', 'weekly', 'monthly']);

function validateTrendsHubOpts(opts) {
  if (opts == null) return {};
  if (typeof opts !== 'object' || Array.isArray(opts)) throw new Error('Invalid trendsHub opts');
  const out = {};
  if (opts.rangeDays !== undefined) {
    const v = opts.rangeDays;
    if (v === 'all' || v === null) {
      out.rangeDays = 0;
    } else if (Number.isInteger(v) && v >= 0 && v <= 36500) {
      out.rangeDays = v;
    } else {
      throw new Error('Invalid trendsHub rangeDays');
    }
  }
  if (opts.group !== undefined && opts.group !== null) {
    if (!VALID_HUB_GROUPS.has(opts.group)) throw new Error('Invalid trendsHub group');
    out.group = opts.group;
  }
  const personaId = _normalizePersonaId(opts.personaId);
  if (personaId != null) out.personaId = personaId;
  // markersOnly: classic-mode fast path — skips metrics computation so
  // loadTrends() runs exactly once per render (via the trends.load channel).
  if (opts.markersOnly === true) out.markersOnly = true;
  // S3 F1: optional explicit window-end anchor (ISO date), e.g. a Timeline
  // window's end, so the hub can anchor on it instead of always re-anchoring
  // on MAX(snapshot_date). Absent = today's behavior, byte-identical.
  if (typeof opts.endIso === 'string' && /^\d{4}-\d{2}-\d{2}/.test(opts.endIso)) {
    out.endIso = opts.endIso.slice(0, 10);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Correlation read model (Phase 2.5, DESIGN-SPEC §5 row 1) — v2:impact:compute
// and v2:leadLag:compute. Metric keys are allowlisted against the exact set
// electron/v2/read-models/correlation-read-model.js supports (mirrors the
// hub metric catalog it composes over) so a malformed/typo'd renderer call
// fails fast at the IPC boundary instead of silently returning notComputable.
// ---------------------------------------------------------------------------
// `monthlyListeners` joined the set on 2026-08-27 (engine audit finding A8):
// Timing had been advertising a post-views-vs-monthly-listeners lead-lag the
// engine could never compute, because this allowlist rejected the key.
const VALID_CORRELATION_METRIC_KEYS = new Set([
  'followers', 'engagement', 'postViews', 'streamsTotal', 'monthlyListeners',
]);
// Base-platform scoping for the two per-platform metrics, so a caller can ask
// about SPOTIFY monthly listeners rather than a cross-service listener sum.
const PLATFORM_KEY_RE = /^[a-z0-9]{1,32}$/;
function _validatePlatformOpt(value, fieldName) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !PLATFORM_KEY_RE.test(value)) {
    throw new Error(`Invalid ${fieldName}`);
  }
  return value;
}
const VALID_CORRELATION_EVENT_TYPES = new Set(['post', 'release', 'pitch', 'milestone']);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function _validateCorrelationEvent(event) {
  if (event == null || typeof event !== 'object' || Array.isArray(event)) {
    throw new Error('Invalid impact event');
  }
  if (!VALID_CORRELATION_EVENT_TYPES.has(event.type)) throw new Error('Invalid impact event type');
  const out = { type: event.type };
  if (event.id !== undefined && event.id !== null) {
    if (typeof event.id === 'string') out.id = validateReleaseId(event.id); // opaque-id rules
    else if (Number.isInteger(event.id) && event.id > 0) out.id = event.id; // postId/pitchId
    else throw new Error('Invalid impact event id');
  }
  if (event.date !== undefined && event.date !== null) {
    if (typeof event.date !== 'string' || !ISO_DATE_RE.test(event.date)) {
      throw new Error('Invalid impact event date');
    }
    out.date = event.date;
  }
  if (!out.id && !out.date) throw new Error('impact event requires an id or a date');
  return out;
}

function _validateWindowDays(value, fieldName, max) {
  if (value === undefined || value === null) return undefined;
  if (!Number.isInteger(value) || value <= 0 || value > max) {
    throw new Error(`Invalid ${fieldName}`);
  }
  return value;
}

function _validateNowOpt(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) throw new Error('Invalid now');
  return value;
}

/**
 * Validate opts for v2:impact:compute. Returns a sanitized copy:
 * { event: {type, id?, date?}, metricKey, windowDays?, now? }. Throws on any
 * malformed shape or a metricKey outside the allowlist.
 */
// 1.6 B6 (Ask lift batching): at most this many { event, windowDays } items
// in one v2:impact:compute call (the lift family asks 24 releases × 2 windows).
const IMPACT_BATCH_MAX = 64;

function validateImpactOpts(opts) {
  if (opts == null || typeof opts !== 'object' || Array.isArray(opts)) {
    throw new Error('Invalid impact opts');
  }
  if (opts.batch !== undefined && opts.batch !== null) {
    // BATCH form: { batch: [{ event, windowDays? }], metricKey, platform?, now? }
    // → the handler answers { results: [...] } in the same order, ONE call.
    if (opts.event !== undefined && opts.event !== null) throw new Error('Invalid impact opts: event and batch together');
    if (!Array.isArray(opts.batch) || opts.batch.length === 0 || opts.batch.length > IMPACT_BATCH_MAX) {
      throw new Error(`Invalid impact batch: expected 1–${IMPACT_BATCH_MAX} items`);
    }
    if (!VALID_CORRELATION_METRIC_KEYS.has(opts.metricKey)) throw new Error('Invalid impact metricKey');
    const batch = opts.batch.map((it) => {
      if (it == null || typeof it !== 'object' || Array.isArray(it)) throw new Error('Invalid impact batch item');
      const item = { event: _validateCorrelationEvent(it.event) };
      const wd = _validateWindowDays(it.windowDays, 'impact windowDays', 3650);
      if (wd !== undefined) item.windowDays = wd;
      return item;
    });
    const out = { batch, metricKey: opts.metricKey };
    const platform = _validatePlatformOpt(opts.platform, 'impact platform');
    if (platform !== undefined) out.platform = platform;
    const now = _validateNowOpt(opts.now);
    if (now !== undefined) out.now = now;
    return out;
  }
  const event = _validateCorrelationEvent(opts.event);
  if (!VALID_CORRELATION_METRIC_KEYS.has(opts.metricKey)) throw new Error('Invalid impact metricKey');
  const out = { event, metricKey: opts.metricKey };
  const platform = _validatePlatformOpt(opts.platform, 'impact platform');
  if (platform !== undefined) out.platform = platform;
  const windowDays = _validateWindowDays(opts.windowDays, 'impact windowDays', 3650);
  if (windowDays !== undefined) out.windowDays = windowDays;
  const now = _validateNowOpt(opts.now);
  if (now !== undefined) out.now = now;
  return out;
}

/**
 * Validate opts for v2:leadLag:compute. Returns a sanitized copy:
 * { metricA, metricB, maxLagDays?, windowDays?, now? }. Throws on any
 * malformed shape or a metric key outside the allowlist.
 */
function validateLeadLagOpts(opts) {
  if (opts == null || typeof opts !== 'object' || Array.isArray(opts)) {
    throw new Error('Invalid leadLag opts');
  }
  if (!VALID_CORRELATION_METRIC_KEYS.has(opts.metricA)) throw new Error('Invalid leadLag metricA');
  if (!VALID_CORRELATION_METRIC_KEYS.has(opts.metricB)) throw new Error('Invalid leadLag metricB');
  const out = { metricA: opts.metricA, metricB: opts.metricB };
  const platformA = _validatePlatformOpt(opts.platformA, 'leadLag platformA');
  if (platformA !== undefined) out.platformA = platformA;
  const platformB = _validatePlatformOpt(opts.platformB, 'leadLag platformB');
  if (platformB !== undefined) out.platformB = platformB;
  const maxLagDays = _validateWindowDays(opts.maxLagDays, 'leadLag maxLagDays', 365);
  if (maxLagDays !== undefined) out.maxLagDays = maxLagDays;
  const windowDays = _validateWindowDays(opts.windowDays, 'leadLag windowDays', 3650);
  if (windowDays !== undefined) out.windowDays = windowDays;
  const now = _validateNowOpt(opts.now);
  if (now !== undefined) out.now = now;
  return out;
}

// ---------------------------------------------------------------------------
// Potential-drivers read model (owner directive §10.6h) — v2:drivers:compute.
// opts = { metricKey?, platform?, profile?, personaId?, windowDays?, now? }.
// The sensitivity `profile` is an ALLOWLISTED coarse chip, never a free number:
// the owner's control over this engine is three named settings, and a renderer
// that could post an arbitrary threshold would be a fourth, hidden one.
// ---------------------------------------------------------------------------
const VALID_DRIVER_METRIC_KEYS = new Set(['monthlyListeners', 'followers', 'streamsTotal']);
// 'all' asks for every sensitivity in one read — the Explore family loader's
// "fetch the whole space, let the chip re-derive" contract. It is a read shape,
// not a fourth threshold.
const VALID_DRIVER_PROFILES = new Set(['strict', 'balanced', 'exploratory', 'all']);

function validateDriversOpts(opts) {
  if (opts === undefined || opts === null) return {};
  if (typeof opts !== 'object' || Array.isArray(opts)) throw new Error('Invalid drivers opts');
  const out = {};
  if (opts.metricKey !== undefined && opts.metricKey !== null) {
    if (!VALID_DRIVER_METRIC_KEYS.has(opts.metricKey)) throw new Error('Invalid drivers metricKey');
    out.metricKey = opts.metricKey;
  }
  if (opts.platform !== undefined) {
    // An explicit null is MEANINGFUL here — it asks for the cross-service sum
    // rather than for the default platform of the chosen metric.
    if (opts.platform === null) out.platform = null;
    else out.platform = _validatePlatformOpt(opts.platform, 'drivers platform');
  }
  if (opts.profile !== undefined && opts.profile !== null) {
    if (!VALID_DRIVER_PROFILES.has(opts.profile)) throw new Error('Invalid drivers profile');
    out.profile = opts.profile;
  }
  if (opts.personaId !== undefined && opts.personaId !== null) {
    out.personaId = validateReleaseId(opts.personaId); // opaque-id rules
  }
  const windowDays = _validateWindowDays(opts.windowDays, 'drivers windowDays', 3650);
  if (windowDays !== undefined) out.windowDays = windowDays;
  const now = _validateNowOpt(opts.now);
  if (now !== undefined) out.now = now;
  return out;
}

// ---------------------------------------------------------------------------
// Briefing read model (Phase 2.5, DESIGN-SPEC §5 row 2) — v2:briefing:load.
// opts = { now?, windowDays? }. `now` accepts either a bare 'YYYY-MM-DD' date
// or a full ISO instant (loadBriefing threads it straight through to
// coverage-read-model's loadCoverage, which wants a full instant — unlike
// the correlation channels' now, which is date-only).
// ---------------------------------------------------------------------------
const ISO_INSTANT_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d+)?Z?)?$/;

function _validateNowInstantOpt(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !ISO_INSTANT_RE.test(value)) throw new Error('Invalid now');
  return value;
}

/**
 * Validate opts for v2:briefing:load. Returns a sanitized copy:
 * { now?, windowDays? }. Throws on any malformed shape.
 */
function validateBriefingOpts(opts) {
  if (opts == null) return {};
  if (typeof opts !== 'object' || Array.isArray(opts)) throw new Error('Invalid briefing opts');
  const out = {};
  const now = _validateNowInstantOpt(opts.now);
  if (now !== undefined) out.now = now;
  const windowDays = _validateWindowDays(opts.windowDays, 'briefing windowDays', 365);
  if (windowDays !== undefined) out.windowDays = windowDays;
  return out;
}

/**
 * Validate opts for v2:timeline:load. Returns a sanitized copy:
 * { startIso, endIso, now? }. startIso/endIso are REQUIRED (a bare
 * 'YYYY-MM-DD' date or a full ISO instant) — mirrors validateBriefingOpts'
 * `now` seam, but the window bounds are mandatory here (the read model has no
 * default window; D1 loads are always caller-windowed). Throws on any
 * malformed shape so a bad renderer call fails fast instead of silently
 * loading an unbounded timeline.
 */
function validateTimelineOpts(opts) {
  if (opts == null || typeof opts !== 'object' || Array.isArray(opts)) {
    throw new Error('Invalid timeline opts');
  }
  if (typeof opts.startIso !== 'string' || !ISO_INSTANT_RE.test(opts.startIso)) {
    throw new Error('Invalid timeline startIso');
  }
  if (typeof opts.endIso !== 'string' || !ISO_INSTANT_RE.test(opts.endIso)) {
    throw new Error('Invalid timeline endIso');
  }
  const out = { startIso: opts.startIso, endIso: opts.endIso };
  const now = _validateNowInstantOpt(opts.now);
  if (now !== undefined) out.now = now;
  return out;
}

/**
 * Validate opts for v2:dashboard:load. Returns a sanitized copy:
 * { personaId?, asOfDate? }. Absent/null keys are not included.
 */
function validateDashboardOpts(opts) {
  if (opts == null) return {};
  if (typeof opts !== 'object' || Array.isArray(opts)) throw new Error('Invalid dashboard opts');
  const out = {};
  const personaId = _normalizePersonaId(opts.personaId);
  if (personaId != null) out.personaId = personaId;
  // W4: optional as-of-date. null/absent = current behavior (no cap).
  const asOfDate = validateAsOfDate(opts.asOfDate);
  if (asOfDate != null) out.asOfDate = asOfDate;
  // release-18 insights: the opt-in long-trend read (Explore > Audience only).
  // Only a literal true is forwarded; anything else is the default (not read).
  if (opts.longTrends === true) out.longTrends = true;
  return out;
}

/**
 * Validate opts for discography:load. Returns a sanitized copy:
 * { asOfDate? }. personaId is not accepted (streaming is artist-level).
 */
function validateDiscographyOpts(opts) {
  if (opts == null) return {};
  if (typeof opts !== 'object' || Array.isArray(opts)) throw new Error('Invalid discography opts');
  const out = {};
  // W4: optional as-of-date. null/absent = current behavior (no cap).
  const asOfDate = validateAsOfDate(opts.asOfDate);
  if (asOfDate != null) out.asOfDate = asOfDate;
  // Export window filter: optional delta window in days. 0 = all-time (delta vs
  // the earliest capture), absent = the 7-day default. Bounded 0..365 integers
  // only so a malformed renderer call fails fast.
  if (opts.windowDays !== undefined && opts.windowDays !== null) {
    const w = Number(opts.windowDays);
    if (!Number.isInteger(w) || w < 0 || w > 365) throw new Error('Invalid discography windowDays');
    out.windowDays = w;
  }
  // summaryOnly: when true the read model skips the full releases list and
  // sourceMix assembly, returning only the 4 summary cards. No security concern —
  // it only REDUCES the response; an invalid value is coerced to false.
  if (opts.summaryOnly) out.summaryOnly = true;
  return out;
}

// Normalize an optional persona id carried inside a read-model opts bag. null /
// undefined / '' / 'all' all collapse to null ("All personas" = artist total).
// A real value is validated with the opaque-id rules and returned. Throws on a
// malformed (non-string / control-char / path-unsafe) id so a bad renderer call
// fails fast instead of silently widening the scope back to the artist.
function _normalizePersonaId(value) {
  if (value === undefined || value === null) return null;
  if (value === 'all') return null;
  if (typeof value !== 'string') throw new Error('Invalid persona id');
  if (value === '') return null;
  return validateReleaseId(value); // same opaque-id rules
}

// ---------------------------------------------------------------------------
// 3.5 rewrite (Stage 2) — personas, discography, CSV-import validators.
// ---------------------------------------------------------------------------

/**
 * Validate a persona payload from personas:create / personas:update. Mirrors the
 * name rules of validateAccountPayload (trim/NFC, length cap, no control chars).
 * Returns a sanitized copy: { name, isPrimary?, payload? }. Throws on bad input.
 * The accountId/personaId are validated separately at the handler boundary.
 */
function validatePersonaPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid persona payload');
  }
  const out = {};
  out.name = _normalizeUserString(payload.name || '', { maxLength: MAX_PERSONA_NAME, fieldName: 'persona name' });
  if (!out.name.trim()) throw new Error('Persona name is required');
  out.name = out.name.trim();

  if (payload.isPrimary !== undefined) {
    if (typeof payload.isPrimary !== 'boolean') throw new Error('persona isPrimary must be a boolean');
    out.isPrimary = payload.isPrimary;
  }
  // Opaque forward-compat payload — capped so a renderer can't push a huge blob
  // into payload_json. Individual fields are the caller's responsibility.
  if (payload.payload !== undefined && payload.payload !== null) {
    if (typeof payload.payload !== 'object' || Array.isArray(payload.payload)) {
      throw new Error('persona payload must be an object');
    }
    const json = JSON.stringify(payload.payload);
    if (json.length > 20_000) throw new Error('persona payload too large');
    out.payload = payload.payload;
  }
  return out;
}

/**
 * Validate a payload for org:identity:set (S8 D2). Additive partial update —
 * mirrors setOrgIdentity's (electron/v2/write-models/orgs.js) own contract:
 * an omitted field is left unchanged; an explicit `null` clears a nullable
 * field. Only name/accent are ever renderer-writable here; avatarPath is
 * NEVER accepted from this validator — it is only ever set by the
 * org:avatar:pick handler after it has read+validated the file itself
 * (mirrors the DISCOGRAPHY.UPLOAD_ARTWORK precedent: the dialog result is
 * the only source of truth for the stored artwork, never a renderer-supplied
 * path string, which would otherwise let a compromised renderer point
 * avatar_path at an arbitrary local file to be read back as a data: URL).
 * Returns a sanitized copy: { name? , accent? }. Throws on malformed input.
 */
function validateOrgIdentityPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid org identity payload');
  }
  const out = {};

  if (payload.name !== undefined) {
    if (payload.name === null) {
      throw new Error('Org name cannot be cleared'); // unlike avatar/accent, name is never nullable
    }
    const name = _normalizeUserString(payload.name, { maxLength: MAX_ORG_NAME, fieldName: 'org name' }).trim();
    if (!name) throw new Error('Org name is required');
    out.name = name;
  }

  if (payload.accent !== undefined) {
    if (payload.accent === null) {
      out.accent = null; // explicit clear, mirrors setOrgIdentity's null-clears semantics
    } else {
      if (typeof payload.accent !== 'string' || !HEX_COLOR_RE.test(payload.accent)) {
        throw new Error('Org accent must be a hex color (#rgb, #rrggbb, or #rrggbbaa)');
      }
      out.accent = payload.accent;
    }
  }

  if (payload.avatarPath !== undefined) {
    throw new Error('avatarPath cannot be set directly — use org:avatar:pick');
  }

  return out;
}

/**
 * Validate the assign-platform args for personas:assign-platform.
 * { platformKey, personaId|null }. platformKey must be a valid compound key;
 * personaId is an opaque id string or null (to clear the assignment).
 */
function validateAssignPlatformPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid assign-platform payload');
  }
  validatePlatformKey(payload.platformKey);
  const out = { platformKey: payload.platformKey };
  if (payload.personaId === undefined || payload.personaId === null) {
    out.personaId = null;
  } else {
    out.personaId = validateReleaseId(payload.personaId); // same id-string rules
  }
  return out;
}

/**
 * Validate a release/persona id. These are SQLite-native row ids — minted as
 * UUIDs by the write-models but kept as opaque strings here so the validator
 * doesn't break if a non-UUID id is ever assigned. Must be a non-empty,
 * path-safe, control-char-free string with a sane length cap. Returns the id.
 */
function validateReleaseId(id) {
  if (typeof id !== 'string') throw new Error('Invalid release id');
  const v = id.normalize('NFC');
  if (!v || v.length > 200) throw new Error('Invalid release id');
  if (CONTROL_CHAR_RE.test(v) || /[/\\]/.test(v)) throw new Error('Invalid release id');
  return v;
}

// Manual album/EP grouping (v2:releaseGroup:create).
const MAX_RELEASE_GROUP_TITLE = 200;
const MAX_RELEASE_GROUP_MEMBERS = 500;
const VALID_RELEASE_GROUP_TYPES = new Set(['album', 'ep']);

/**
 * Validate the payload for v2:releaseGroup:create. Returns a sanitized copy:
 * { title, releaseType: 'album'|'ep', releaseDate: 'YYYY-MM-DD'|null,
 *   memberReleaseIds: string[] (deduped, order preserved) }.
 *
 * Rules:
 *   - title: required, NFC-normalized, trimmed, ≤200 chars, no control chars.
 *   - releaseType: 'album' | 'ep' (case-insensitive in, lowercase out).
 *   - releaseDate: optional bare YYYY-MM-DD (same rule as validateAsOfDate).
 *   - memberReleaseIds: array of 2–500 opaque release ids (validateReleaseId
 *     each); duplicates collapse; fewer than 2 DISTINCT ids throws (a one-song
 *     "album" is a single — the write model enforces the same floor).
 * Throws on anything malformed so a bad renderer call fails fast.
 */
function validateReleaseGroupPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid release group payload');
  }
  const title = _normalizeUserString(payload.title || '', {
    maxLength: MAX_RELEASE_GROUP_TITLE, fieldName: 'group title',
  }).trim();
  if (!title) throw new Error('Group title is required');

  const releaseType = String(payload.releaseType || '').toLowerCase();
  if (!VALID_RELEASE_GROUP_TYPES.has(releaseType)) {
    throw new Error("releaseType must be 'album' or 'ep'");
  }

  let releaseDate = null;
  if (payload.releaseDate !== undefined && payload.releaseDate !== null && payload.releaseDate !== '') {
    if (typeof payload.releaseDate !== 'string' || !BARE_DATE_RE.test(payload.releaseDate.trim())) {
      throw new Error('releaseDate must be YYYY-MM-DD');
    }
    releaseDate = payload.releaseDate.trim();
  }

  const raw = payload.memberReleaseIds;
  if (!Array.isArray(raw)) throw new Error('memberReleaseIds must be an array');
  if (raw.length > MAX_RELEASE_GROUP_MEMBERS) throw new Error('Too many member releases');
  const seen = new Set();
  const memberReleaseIds = [];
  for (const id of raw) {
    const v = validateReleaseId(id);
    if (!seen.has(v)) { seen.add(v); memberReleaseIds.push(v); }
  }
  if (memberReleaseIds.length < 2) {
    throw new Error('A group needs at least 2 releases');
  }

  return { title, releaseType, releaseDate, memberReleaseIds };
}

/**
 * Validate a post id for v2:postDetail:load. posts.id is the SQLite integer
 * primary key (an autoincrement rowid), NOT a UUID — so the post-detail channel
 * carries the numeric id, matching how the post-history / dashboard read models
 * surface `post.id`. Mirrors the creative-ref postId rule (positive integer).
 * Returns the validated integer.
 */
function validatePostId(id) {
  if (!Number.isInteger(id) || id <= 0) throw new Error('postId must be a positive integer');
  return id;
}

// CSV-import service allow-list. null/absent means "auto-detect" (Stage 4 sniffs
// the columns); an explicit value pins the parser. Keep in sync with the
// stream_imports.service column comment and the mock importCsv.services ids.
const ALLOWED_CSV_SERVICES = new Set(['spotify', 'apple', 'amazon', 'pandora', 'youtube']);
const ALLOWED_CSV_FORMATS = new Set(['audience-timeline', 'all-time-songs']);

/**
 * Validate options for the CSV-import channels. Returns a sanitized copy:
 * { service: string|null, format?: string }. service must be in the allow-list
 * or null/absent (auto-detect). format is optional and, when present, must be a
 * known format. Throws on anything else.
 */
function validateCsvImportOptions(opts) {
  if (opts == null) return { service: null };
  if (typeof opts !== 'object' || Array.isArray(opts)) throw new Error('Invalid CSV import options');
  const out = {};
  if (opts.service === undefined || opts.service === null) {
    out.service = null;
  } else {
    if (typeof opts.service !== 'string' || !ALLOWED_CSV_SERVICES.has(opts.service)) {
      throw new Error('Invalid CSV import service');
    }
    out.service = opts.service;
  }
  if (opts.format !== undefined && opts.format !== null) {
    if (typeof opts.format !== 'string' || !ALLOWED_CSV_FORMATS.has(opts.format)) {
      throw new Error('Invalid CSV import format');
    }
    out.format = opts.format;
  }
  return out;
}

// ---------------------------------------------------------------------------
// W3 — milestones and export-history validators.
// ---------------------------------------------------------------------------

// Bare ISO date regex: YYYY-MM-DD. Month 01–12, day 01–31.
// A full calendrical plausibility check (e.g. Feb 30) is intentionally not
// done — the DB stores whatever the caller supplies; over/under days are at
// worst a cosmetic issue and never a security issue.
const BARE_DATE_RE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

// ---------------------------------------------------------------------------
// W4: as-of-date validation — used by dashboard, discography, and post-history
// opts bags. An asOfDate caps read-model queries so the export report reflects
// a prior week's data rather than current-day data.
// ---------------------------------------------------------------------------

/**
 * Validate an optional asOfDate in a read-model opts bag. Returns the
 * validated 'YYYY-MM-DD' string or null (absent/null/undefined = no cap =
 * current behavior). Throws on a malformed value so a bad renderer call
 * fails fast instead of silently ignoring the cap.
 *
 * Style mirrors validateMilestonePayload's date check: BARE_DATE_RE + year
 * plausibility. Does NOT accept a full ISO timestamp (the export adapter
 * computes a clean YYYY-MM-DD before placing this in opts).
 *
 * @param {string|null|undefined} value
 * @returns {string|null}
 */
function validateAsOfDate(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new Error('asOfDate must be a YYYY-MM-DD string');
  const v = value.trim();
  if (!BARE_DATE_RE.test(v)) throw new Error('asOfDate must be YYYY-MM-DD');
  const year = parseInt(v.slice(0, 4), 10);
  if (year < 1900 || year > 9999) throw new Error('asOfDate year out of range');
  return v;
}

// Elias label length — generous enough for an event name, tight enough to cap
// the payload_json column. Mirrors the MAX_SETTINGS_STRING / workspace-name cap.
const MAX_MILESTONE_LABEL = 200;

/**
 * Validate a milestone payload from milestones:create. Throws on bad input;
 * returns sanitized { date: 'YYYY-MM-DD', label: string }. The accountId is
 * validated separately at the handler boundary.
 *
 * @param {{ date: string, label: string }} payload
 */
function validateMilestonePayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid milestone payload');
  }

  // Date: must be a 'YYYY-MM-DD' string (bare or ISO timestamp with date part).
  let date = payload.date;
  if (typeof date !== 'string') throw new Error('milestone date must be a string');
  date = date.trim();
  // Accept a full ISO timestamp by slicing to the date part.
  if (date.length > 10) date = date.slice(0, 10);
  if (!BARE_DATE_RE.test(date)) throw new Error('milestone date must be YYYY-MM-DD');
  // Plausibility: year must be in a reasonable range.
  const year = parseInt(date.slice(0, 4), 10);
  if (year < 1900 || year > 9999) throw new Error('milestone date year out of range');

  // Label: non-empty NFC string, length-capped, no control chars.
  let label = _normalizeUserString(payload.label || '', {
    maxLength: MAX_MILESTONE_LABEL,
    fieldName: 'milestone label',
  });
  if (!label || !label.trim()) throw new Error('milestone label is required');
  label = label.trim();

  return { date, label };
}

/**
 * Validate a milestone/export opaque string id (same opaque-id rules as
 * validateReleaseId but named explicitly for callers). Returns the id.
 */
function validateMilestoneId(id) {
  if (typeof id !== 'string') throw new Error('Invalid milestone id');
  const v = id.normalize('NFC');
  if (!v || v.length > 200) throw new Error('Invalid milestone id');
  if (CONTROL_CHAR_RE.test(v) || /[/\\]/.test(v)) throw new Error('Invalid milestone id');
  return v;
}

// ---------------------------------------------------------------------------
// Goals (migration 029) — payload + id validators. STRUCTURAL only; the
// target>baseline honesty check for metric goals lives in the write-model
// (createGoal), which has DB access to read the baseline. This validator never
// touches the DB.
// ---------------------------------------------------------------------------
const GOAL_TYPES = new Set(['content_cadence', 'placement_target', 'metric_target']);
const GOAL_WINDOW_UNITS = new Set(['week', 'month', 'deadline']);
const GOAL_METRIC_KEYS = new Set(['followers', 'monthly_listeners']);
const MAX_GOAL_TITLE = 200;
const MAX_GOAL_MARKER = 200;

/**
 * Validate a goals:create payload. Returns sanitized
 * { type, title, target, windowUnit, windowAnchor, marker, platform, metricKey }.
 * Throws on any structural violation so a malformed renderer call fails fast.
 */
function validateGoalPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid goal payload');
  }

  const type = payload.type;
  if (typeof type !== 'string' || !GOAL_TYPES.has(type)) {
    throw new Error('goal type must be content_cadence, placement_target, or metric_target');
  }

  let title = _normalizeUserString(payload.title || '', { maxLength: MAX_GOAL_TITLE, fieldName: 'goal title' });
  if (!title || !title.trim()) throw new Error('goal title is required');
  title = title.trim();

  const target = payload.target;
  if (!Number.isInteger(target) || target < 1) throw new Error('goal target must be a positive integer');

  const windowUnit = payload.windowUnit;
  if (typeof windowUnit !== 'string' || !GOAL_WINDOW_UNITS.has(windowUnit)) {
    throw new Error('goal windowUnit must be week, month, or deadline');
  }
  // type ↔ windowUnit consistency: cadence is rolling (week/month); the deadline
  // types (placement/metric) fix their end at window_anchor.
  if (type === 'content_cadence') {
    if (windowUnit !== 'week' && windowUnit !== 'month') {
      throw new Error('content_cadence goals use a week or month window');
    }
  } else if (windowUnit !== 'deadline') {
    throw new Error(`${type} goals use a deadline window`);
  }

  let windowAnchor = payload.windowAnchor;
  if (typeof windowAnchor !== 'string') throw new Error('goal windowAnchor must be a string');
  windowAnchor = windowAnchor.trim();
  if (windowAnchor.length > 10) windowAnchor = windowAnchor.slice(0, 10);
  if (!BARE_DATE_RE.test(windowAnchor)) throw new Error('goal windowAnchor must be YYYY-MM-DD');
  const yr = parseInt(windowAnchor.slice(0, 4), 10);
  if (yr < 1900 || yr > 9999) throw new Error('goal windowAnchor year out of range');

  let marker = '';
  if (payload.marker != null && payload.marker !== '') {
    marker = _normalizeUserString(payload.marker, { maxLength: MAX_GOAL_MARKER, fieldName: 'goal marker' }).trim();
  }

  let platform = '';
  if (payload.platform != null && payload.platform !== '') {
    const p = String(payload.platform).trim();
    if (!PLATFORM_RE.test(p)) throw new Error('goal platform must be a platform key');
    platform = p;
  }

  let metricKey = '';
  if (type === 'metric_target') {
    const mk = payload.metricKey;
    if (typeof mk !== 'string' || !GOAL_METRIC_KEYS.has(mk)) {
      throw new Error('metric_target goals require metricKey followers or monthly_listeners');
    }
    metricKey = mk;
    if (!platform) throw new Error('metric_target goals require a platform');
  }

  return { type, title, target, windowUnit, windowAnchor, marker, platform, metricKey };
}

/**
 * Validate a goal id (goals.id is an INTEGER PK). Accepts a positive integer or a
 * numeric string; returns the integer. Throws otherwise.
 */
function validateGoalId(id) {
  const n = typeof id === 'number'
    ? id
    : (typeof id === 'string' && /^\d+$/.test(id) ? parseInt(id, 10) : NaN);
  if (!Number.isInteger(n) || n < 1) throw new Error('Invalid goal id');
  return n;
}

// ---------------------------------------------------------------------------
// Saved investigations (migration 047) — the saved Explore QUESTION.
//
// THE SPLIT, stated so a later edit does not blur it: this boundary validates
// the SHAPE of a saved question, never its vocabulary. The five families and
// their chip values live in renderer/social/screens/explore/families.js, and
// duplicating that registry here would mean a sixth family could not ship
// without a main-process change — while adding no safety, since main never
// interprets a family or a chip value. What main DOES owe the store is that
// nothing arriving here can be a control-char injection, an unbounded blob, or
// a path-shaped id, and that is exactly what these three enforce.
// ---------------------------------------------------------------------------

const MAX_INVESTIGATION_NAME = 120;
// A question-grammar family id or segment id. Slug-shaped and short: it is a
// registry key, never a path segment and never interpolated into SQL.
const INVESTIGATION_SLUG_RE = /^[a-z][a-z0-9_-]{0,31}$/;
// Chip params per family. The widest family today declares two; the cap is a
// blob guard, not a grammar claim.
const MAX_INVESTIGATION_PARAMS = 12;
const MAX_INVESTIGATION_PARAM_VALUE = 200;
const MAX_INVESTIGATION_HIDDEN_PLATFORMS = 50;
const MAX_INVESTIGATION_QUESTION = 400;

/**
 * Validate a saved-investigation id. The write model mints a uuid, but the id
 * is opaque to this boundary — same rules as an opaque release id (no control
 * chars, no path separators, bounded).
 */
function validateInvestigationId(id) {
  if (typeof id !== 'string') throw new Error('Invalid investigation id');
  const v = id.normalize('NFC');
  if (!v || v.length > 200) throw new Error('Invalid investigation id');
  if (CONTROL_CHAR_RE.test(v) || /[/\\]/.test(v)) throw new Error('Invalid investigation id');
  return v;
}

/** The analyst's own label for a saved question. Trimmed, NFC, bounded. */
function validateInvestigationName(name) {
  const v = _normalizeUserString(name == null ? '' : name, {
    maxLength: MAX_INVESTIGATION_NAME,
    fieldName: 'investigation name',
  });
  const trimmed = String(v).trim();
  if (!trimmed) throw new Error('investigation name is required');
  return trimmed;
}

/**
 * Validate an investigations:save payload. Returns a sanitized copy:
 *   { name, family, params, segment, personaId, personaName, hiddenPlatforms, question }
 *
 * `params` is flattened to a string→string map: a chip value is a registry key
 * the renderer looks a label up by, so anything that is not a string (or null,
 * which is the honest "no option selectable" state the geo family sits in) is a
 * malformed call rather than a value to coerce.
 */
function validateInvestigationPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid investigation payload');
  }

  const name = validateInvestigationName(payload.name);

  const family = payload.family;
  if (typeof family !== 'string' || !INVESTIGATION_SLUG_RE.test(family)) {
    throw new Error('investigation family must be a question-family id');
  }

  let segment = 'investigations';
  if (payload.segment != null && payload.segment !== '') {
    if (typeof payload.segment !== 'string' || !INVESTIGATION_SLUG_RE.test(payload.segment)) {
      throw new Error('investigation segment must be a segment id');
    }
    segment = payload.segment;
  }

  const rawParams = payload.params;
  const params = {};
  if (rawParams != null) {
    if (typeof rawParams !== 'object' || Array.isArray(rawParams)) {
      throw new Error('investigation params must be an object');
    }
    const keys = Object.keys(rawParams);
    if (keys.length > MAX_INVESTIGATION_PARAMS) {
      throw new Error(`investigation params exceed ${MAX_INVESTIGATION_PARAMS} entries`);
    }
    for (const key of keys) {
      if (!INVESTIGATION_SLUG_RE.test(key)) throw new Error('investigation param key must be a slug');
      const value = rawParams[key];
      // null is a REAL chip state ("nothing selectable for this dimension"), so
      // it is stored as null rather than dropped — dropping it would make a
      // reopened question silently fall back to a default the analyst never chose.
      if (value === null) { params[key] = null; continue; }
      params[key] = _normalizeUserString(value, {
        maxLength: MAX_INVESTIGATION_PARAM_VALUE,
        fieldName: `investigation param ${key}`,
      });
    }
  }

  const personaId = _normalizePersonaId(payload.personaId);
  let personaName = '';
  if (payload.personaName != null && payload.personaName !== '') {
    personaName = _normalizeUserString(payload.personaName, {
      maxLength: MAX_PERSONA_NAME,
      fieldName: 'investigation personaName',
    }).trim();
  }

  const hiddenPlatforms = [];
  if (payload.hiddenPlatforms != null) {
    if (!Array.isArray(payload.hiddenPlatforms)) {
      throw new Error('investigation hiddenPlatforms must be an array');
    }
    if (payload.hiddenPlatforms.length > MAX_INVESTIGATION_HIDDEN_PLATFORMS) {
      throw new Error(`investigation hiddenPlatforms exceed ${MAX_INVESTIGATION_HIDDEN_PLATFORMS} entries`);
    }
    for (const key of payload.hiddenPlatforms) {
      const k = typeof key === 'string' ? key.trim() : '';
      if (!PLATFORM_RE.test(k)) throw new Error('investigation hiddenPlatforms must be platform keys');
      if (hiddenPlatforms.indexOf(k) < 0) hiddenPlatforms.push(k);
    }
  }

  let question = '';
  if (payload.question != null && payload.question !== '') {
    question = _normalizeUserString(payload.question, {
      maxLength: MAX_INVESTIGATION_QUESTION,
      fieldName: 'investigation question',
    }).trim();
  }

  return { name, family, params, segment, personaId, personaName, hiddenPlatforms, question };
}

// ---------------------------------------------------------------------------
// Saved report compositions (migration 048) — the saved DOCUMENT RECIPE.
//
// THE SPLIT, and note it is the MIRROR IMAGE of the investigations split above.
// A question family is interpreted by the RENDERER, so main validates shape and
// the renderer owns the vocabulary. A report SECTION is interpreted by MAIN
// (electron/v2/report/catalog.js is what calls the read model), so main owns the
// vocabulary — and yet this boundary STILL validates shape only. The reason is
// forward compatibility in the other direction: a composition saved by a later
// build names sections an earlier build has never heard of, and the honest
// handling of that is an UNAVAILABLE section with a reason (compose.js), not a
// rejected payload that makes the whole saved document unopenable. So an unknown
// section id passes this boundary and is refused, visibly, one layer in.
//
// What main DOES owe the store is that nothing arriving here is a control-char
// injection, an unbounded blob, or a path-shaped id.
// ---------------------------------------------------------------------------

const MAX_COMPOSITION_NAME = 120;
// `group.slug` — the catalog's id grammar. Never a path segment, never
// interpolated into SQL.
const COMPOSITION_SECTION_ID_RE = /^[a-z][a-z0-9-]{0,31}\.[a-z][a-z0-9-]{0,47}$/;
const COMPOSITION_SLUG_RE = /^[a-z][a-z0-9_-]{0,31}$/;
// Per-section param KEYS are camelCase, unlike preset/window slugs: they name
// fields the serializers read (`releaseIds`, `investigationIds`, `windowDays`),
// and forcing them to kebab here would mean every serializer translating a key
// it already has a name for.
const COMPOSITION_PARAM_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/;
const MAX_COMPOSITION_SECTIONS = 40;
const MAX_COMPOSITION_PARAM_KEYS = 12;
const MAX_COMPOSITION_PARAM_VALUE = 200;
// Multi-pick sub-lists (releases, saved questions, audience toggles) are arrays
// of ids. The cap is a blob guard, not a catalog claim.
const MAX_COMPOSITION_PARAM_ITEMS = 200;
const MAX_COMPOSITION_WINDOW_LABEL = 120;
const MAX_COMPOSITION_SCOPE_LINE = 400;

/** Opaque composition id — same rules as an investigation id. */
function validateCompositionId(id) {
  if (typeof id !== 'string') throw new Error('Invalid composition id');
  const v = id.normalize('NFC');
  if (!v || v.length > 200) throw new Error('Invalid composition id');
  if (CONTROL_CHAR_RE.test(v) || /[/\\]/.test(v)) throw new Error('Invalid composition id');
  return v;
}

/** The analyst's own label for a saved composition. Trimmed, NFC, bounded. */
function validateCompositionName(name) {
  const v = _normalizeUserString(name == null ? '' : name, {
    maxLength: MAX_COMPOSITION_NAME,
    fieldName: 'composition name',
  });
  const trimmed = String(v).trim();
  if (!trimmed) throw new Error('composition name is required');
  return trimmed;
}

function _validateCompositionParams(raw, sectionId) {
  const params = {};
  if (raw == null) return params;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`composition params for ${sectionId} must be an object`);
  }
  const keys = Object.keys(raw);
  if (keys.length > MAX_COMPOSITION_PARAM_KEYS) {
    throw new Error(`composition params for ${sectionId} exceed ${MAX_COMPOSITION_PARAM_KEYS} entries`);
  }
  for (const key of keys) {
    if (!COMPOSITION_PARAM_KEY_RE.test(key)) throw new Error('composition param key must be a field name');
    const value = raw[key];
    // null is a REAL state ("nothing selectable for this dimension"), kept
    // rather than dropped so a reopened composition cannot fall back to a
    // default the analyst never chose.
    if (value === null) { params[key] = null; continue; }
    if (Array.isArray(value)) {
      if (value.length > MAX_COMPOSITION_PARAM_ITEMS) {
        throw new Error(`composition param ${key} exceeds ${MAX_COMPOSITION_PARAM_ITEMS} entries`);
      }
      params[key] = value.map((item) => _normalizeUserString(item, {
        maxLength: MAX_COMPOSITION_PARAM_VALUE,
        fieldName: `composition param ${key}`,
      }));
      continue;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      // A numeric knob (windowDays) — kept numeric so the serializer's
      // Number.isInteger guard is a real check rather than a string test.
      params[key] = Math.trunc(value);
      continue;
    }
    params[key] = _normalizeUserString(value, {
      maxLength: MAX_COMPOSITION_PARAM_VALUE,
      fieldName: `composition param ${key}`,
    });
  }
  return params;
}

/**
 * The picked sections, in pick order. Duplicates are NOT rejected here — the
 * engine dedupes them (first wins) because a double-check is a UI slip, not a
 * malformed call, and refusing to save the whole document over it would lose the
 * analyst's work.
 */
function _validateCompositionSections(raw) {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw new Error('composition sections must be an array');
  if (raw.length > MAX_COMPOSITION_SECTIONS) {
    throw new Error(`composition sections exceed ${MAX_COMPOSITION_SECTIONS} entries`);
  }
  const out = [];
  for (const entry of raw) {
    const sectionId = (entry && typeof entry === 'object' && !Array.isArray(entry))
      ? entry.sectionId
      : entry;
    if (typeof sectionId !== 'string' || !COMPOSITION_SECTION_ID_RE.test(sectionId)) {
      throw new Error('composition section id must be a catalog section id');
    }
    out.push({
      sectionId,
      params: _validateCompositionParams(entry && entry.params, sectionId),
    });
  }
  return out;
}

/**
 * The composer-global AS-OF window: { preset, start, end, label }. SCOPE, not
 * data — it is part of the sentence the document prints (E-5).
 */
function _validateCompositionWindow(raw) {
  if (raw == null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('composition window must be an object');
  }
  const out = {};
  if (raw.preset != null && raw.preset !== '') {
    if (typeof raw.preset !== 'string' || !COMPOSITION_SLUG_RE.test(raw.preset)) {
      throw new Error('composition window preset must be a preset id');
    }
    out.preset = raw.preset;
  }
  // THE REPORT PERIOD (S9 follow-up, owner defect "the report has no time
  // frame"). `days` is the span the composer's period chips write — 0 means
  // "all captures", which is the document's honest default and is dropped
  // rather than persisted, so an older saved composition and a deliberately
  // all-time one are the same shape. Bounded at ten years, matching the other
  // windowDays validators in this file.
  if (raw.days != null && raw.days !== '') {
    const d = Number(raw.days);
    if (!Number.isInteger(d) || d < 0 || d > 3650) {
      throw new Error('composition window days must be an integer between 0 and 3650');
    }
    if (d > 0) out.days = d;
  }
  for (const key of ['start', 'end']) {
    if (raw[key] == null || raw[key] === '') continue;
    if (typeof raw[key] !== 'string' || !ISO_DATE_RE.test(raw[key])) {
      throw new Error(`composition window ${key} must be a YYYY-MM-DD date`);
    }
    out[key] = raw[key];
  }
  if (out.start && out.end && out.start > out.end) {
    throw new Error('composition window start must not be after its end');
  }
  if (raw.label != null && raw.label !== '') {
    out.label = _normalizeUserString(raw.label, {
      maxLength: MAX_COMPOSITION_WINDOW_LABEL,
      fieldName: 'composition window label',
    }).trim();
  }
  return out;
}

/**
 * Validate a report-compositions:save payload. Returns a sanitized copy:
 *   { name, sections, preset, personaId, personaName, window, scopeLine }
 */
function validateCompositionPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid composition payload');
  }
  const name = validateCompositionName(payload.name);

  let preset = '';
  if (payload.preset != null && payload.preset !== '') {
    if (typeof payload.preset !== 'string' || !COMPOSITION_SLUG_RE.test(payload.preset)) {
      throw new Error('composition preset must be a preset id');
    }
    preset = payload.preset;
  }

  const personaId = _normalizePersonaId(payload.personaId);
  let personaName = '';
  if (payload.personaName != null && payload.personaName !== '') {
    personaName = _normalizeUserString(payload.personaName, {
      maxLength: MAX_PERSONA_NAME,
      fieldName: 'composition personaName',
    }).trim();
  }

  let scopeLine = '';
  if (payload.scopeLine != null && payload.scopeLine !== '') {
    scopeLine = _normalizeUserString(payload.scopeLine, {
      maxLength: MAX_COMPOSITION_SCOPE_LINE,
      fieldName: 'composition scopeLine',
    }).trim();
  }

  return {
    name,
    sections: _validateCompositionSections(payload.sections),
    preset,
    personaId,
    personaName,
    window: _validateCompositionWindow(payload.window),
    scopeLine,
  };
}

/**
 * Validate a report-compositions:update patch. Returns ONLY the keys the caller
 * actually supplied, so `undefined` ("leave alone") and an explicit null persona
 * ("widen to all personas") stay different intents all the way to the write
 * model. An empty patch is legal and is a no-op.
 */
function validateCompositionPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('Invalid composition patch');
  }
  const out = {};
  if ('sections' in patch) out.sections = _validateCompositionSections(patch.sections);
  if ('window' in patch) out.window = _validateCompositionWindow(patch.window);
  if ('preset' in patch) {
    if (patch.preset != null && patch.preset !== '') {
      if (typeof patch.preset !== 'string' || !COMPOSITION_SLUG_RE.test(patch.preset)) {
        throw new Error('composition preset must be a preset id');
      }
      out.preset = patch.preset;
    } else {
      out.preset = '';
    }
  }
  if ('personaId' in patch) out.personaId = _normalizePersonaId(patch.personaId);
  if ('personaName' in patch) {
    out.personaName = (patch.personaName == null || patch.personaName === '')
      ? ''
      : _normalizeUserString(patch.personaName, {
        maxLength: MAX_PERSONA_NAME, fieldName: 'composition personaName',
      }).trim();
  }
  if ('scopeLine' in patch) {
    out.scopeLine = (patch.scopeLine == null || patch.scopeLine === '')
      ? ''
      : _normalizeUserString(patch.scopeLine, {
        maxLength: MAX_COMPOSITION_SCOPE_LINE, fieldName: 'composition scopeLine',
      }).trim();
  }
  return out;
}

/**
 * Validate a report-compositions:compose request. Two shapes, and exactly one of
 * them: `{ compositionId }` composes a SAVED recipe (the handler re-reads it, so
 * the renderer cannot hand main a scope the store does not hold), or an inline
 * `{ sections, personaId, window }` composes the live composer state before it
 * has ever been saved. Returns { compositionId } | { sections, personaId, window, ... }.
 */
function validateComposeRequest(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new Error('Invalid compose request');
  }
  if (request.compositionId != null && request.compositionId !== '') {
    return { compositionId: validateCompositionId(request.compositionId) };
  }
  return {
    sections: _validateCompositionSections(request.sections),
    personaId: _normalizePersonaId(request.personaId),
    window: _validateCompositionWindow(request.window),
    name: request.name == null || request.name === ''
      ? ''
      : _normalizeUserString(request.name, {
        maxLength: MAX_COMPOSITION_NAME, fieldName: 'composition name',
      }).trim(),
    preset: (typeof request.preset === 'string' && COMPOSITION_SLUG_RE.test(request.preset))
      ? request.preset : '',
  };
}

// ---------------------------------------------------------------------------
// Attribution v1 (migration 028) — post_release_links payload + id validators.
// STRUCTURAL only; the write-model owns the UNIQUE-key upsert semantics and the
// scanner. All ids here mirror the existing conventions: posts.id is an integer
// PK (validatePostId already covers it), releases.id is an opaque string
// (validateReleaseId already covers it), post_release_links.id is an integer PK
// (mirrors validateGoalId).
// ---------------------------------------------------------------------------
const MAX_ATTRIBUTION_MARKER = 200;

/**
 * Validate a post_release_links.id (INTEGER PK). Accepts a positive integer or
 * a numeric string; returns the integer. Mirrors validateGoalId. Throws otherwise.
 */
function validateAttributionLinkId(id) {
  const n = typeof id === 'number'
    ? id
    : (typeof id === 'string' && /^\d+$/.test(id) ? parseInt(id, 10) : NaN);
  if (!Number.isInteger(n) || n < 1) throw new Error('Invalid attribution link id');
  return n;
}

/**
 * Validate the payload for attribution:link (manual "tag this post" action).
 * Returns sanitized { postId, releaseId }. Throws on anything malformed.
 */
function validateAttributionLinkPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid attribution link payload');
  }
  const postId = validatePostId(payload.postId);
  const releaseId = validateReleaseId(payload.releaseId);
  return { postId, releaseId };
}

/**
 * Validate the payload for attribution:scan (marker back-scan for a release).
 * Returns sanitized { releaseId, marker }. marker is a required, non-empty,
 * NFC-normalized, control-char-free string (the artist's configured natural
 * marker — a hashtag or phrase, NOT a synthetic slug per D9). Throws on
 * anything malformed.
 */
function validateAttributionScanPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid attribution scan payload');
  }
  const releaseId = validateReleaseId(payload.releaseId);
  let marker = _normalizeUserString(payload.marker || '', {
    maxLength: MAX_ATTRIBUTION_MARKER,
    fieldName: 'attribution marker',
  });
  if (!marker || !marker.trim()) throw new Error('A marker is required to scan');
  marker = marker.trim();
  return { releaseId, marker };
}

/**
 * Validate options for attribution:overlay. Returns sanitized
 * { releaseId, windowStart, windowEnd } (both bare YYYY-MM-DD dates). Throws on
 * anything malformed.
 */
function validateAttributionOverlayOpts(releaseId, opts) {
  const rid = validateReleaseId(releaseId);
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) {
    throw new Error('Invalid attribution overlay options');
  }
  const windowStart = String(opts.windowStart || '').trim();
  const windowEnd = String(opts.windowEnd || '').trim();
  if (!BARE_DATE_RE.test(windowStart)) throw new Error('overlay windowStart must be YYYY-MM-DD');
  if (!BARE_DATE_RE.test(windowEnd)) throw new Error('overlay windowEnd must be YYYY-MM-DD');
  return { releaseId: rid, windowStart, windowEnd };
}

/**
 * Validate a batch of post ids for attribution:promo-pills. Returns a
 * deduplicated array of validated positive integers, capped at 500 (a Posts
 * page load never exceeds a few hundred rows). Throws on a non-array; silently
 * drops any individual id that fails validatePostId rather than throwing (a
 * stray bad id in a large batch shouldn't fail the whole pill lookup).
 */
function validateAttributionPostIdsBatch(ids) {
  if (!Array.isArray(ids)) throw new Error('postIds must be an array');
  const capped = ids.slice(0, 500);
  const out = [];
  const seen = new Set();
  for (const id of capped) {
    let v;
    try { v = validatePostId(id); } catch (_) { continue; }
    if (!seen.has(v)) { seen.add(v); out.push(v); }
  }
  return out;
}

/**
 * Validate options for exportHistory:list. Returns sanitized
 * { accountId?: string, limit?: number }. accountId is optional; when present
 * it must pass validateAccountId. limit is a bounded positive integer.
 */
function validateExportHistoryListOpts(opts) {
  if (opts == null) return {};
  if (typeof opts !== 'object' || Array.isArray(opts)) {
    throw new Error('Invalid export history list options');
  }
  const out = {};
  if (opts.accountId !== undefined && opts.accountId !== null) {
    // Throws if invalid — propagates to the handler boundary.
    validateAccountId(opts.accountId);
    out.accountId = opts.accountId;
  }
  if (opts.limit !== undefined && opts.limit !== null) {
    const lim = opts.limit;
    if (!Number.isInteger(lim) || lim < 1 || lim > 500) {
      throw new Error('export history limit must be an integer between 1 and 500');
    }
    out.limit = lim;
  }
  return out;
}

// ---------------------------------------------------------------------------
// W5 — Export save/copy-link payload validator.
// ---------------------------------------------------------------------------

const ALLOWED_EXPORT_KINDS   = new Set(['report', 'spreadsheet']);
const ALLOWED_REPORT_FORMATS_EXPORT = new Set(['pdf', 'web', 'excel']);
const ALLOWED_SS_FORMATS_EXPORT     = new Set(['csv', 'excel', 'google-sheets']);
// All valid formats across both kinds (for open/copy-link which are format-agnostic)
const ALL_EXPORT_FORMATS = new Set([...ALLOWED_REPORT_FORMATS_EXPORT, ...ALLOWED_SS_FORMATS_EXPORT]);

// Max sizes for the html / sheets content the renderer passes in.
const MAX_HTML_BYTES  = 4 * 1024 * 1024;   // 4 MB — reasonable PDF source
const MAX_SHEETS_TABS = 20;
const MAX_SHEET_ROWS  = 100_000;
const MAX_SHEET_COLS  = 200;
const MAX_CELL_LENGTH = 32_767;             // Excel cell cap

// Path-safety: filenames must be basenames — no directory separators, traversal,
// leading dots, null bytes, or control chars. The extension is stripped before
// checking because callers may or may not include it.
function _validateExportFilename(name) {
  if (typeof name !== 'string') throw new Error('export filename must be a string');
  const n = name.normalize('NFC').trim();
  if (!n || n.length > 255) throw new Error('export filename must be 1–255 chars');
  if (CONTROL_CHAR_RE.test(n)) throw new Error('export filename contains control characters');
  if (/[/\\]/.test(n)) throw new Error('export filename must be a basename (no path separators)');
  if (n === '.' || n === '..') throw new Error('export filename traversal rejected');
  if (n.startsWith('.')) throw new Error('export filename may not start with a dot');
  return n;
}

/**
 * Validate the payload for EXPORT.SAVE and EXPORT.COPY_LINK.
 * Returns a sanitized copy: { kind, format, filename, html?, sheets?, rangeLabel? }.
 * Throws on bad input.
 *
 * @param {{ kind:string, format:string, filename:string, html?:string, sheets?:Array, rangeLabel?:string }} payload
 */
function validateExportSavePayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid export payload');
  }

  const out = {};

  // kind
  if (!ALLOWED_EXPORT_KINDS.has(payload.kind)) {
    throw new Error(`export kind must be one of: ${[...ALLOWED_EXPORT_KINDS].join(', ')}`);
  }
  out.kind = payload.kind;

  // format — must be valid for the given kind
  const allowedFormats = out.kind === 'report' ? ALLOWED_REPORT_FORMATS_EXPORT : ALLOWED_SS_FORMATS_EXPORT;
  if (!ALL_EXPORT_FORMATS.has(payload.format)) {
    throw new Error(`export format "${payload.format}" is not a known format`);
  }
  if (!allowedFormats.has(payload.format)) {
    throw new Error(`export format "${payload.format}" is not valid for kind "${out.kind}"`);
  }
  out.format = payload.format;

  // filename (safe basename)
  out.filename = _validateExportFilename(payload.filename);

  // html — required for pdf/web, optional for others; capped string
  if (payload.html !== undefined && payload.html !== null) {
    if (typeof payload.html !== 'string') throw new Error('export html must be a string');
    if (Buffer.byteLength(payload.html, 'utf8') > MAX_HTML_BYTES) {
      throw new Error(`export html exceeds ${MAX_HTML_BYTES / 1024 / 1024} MB cap`);
    }
    out.html = payload.html;
  }
  if ((out.format === 'pdf' || out.format === 'web') && !out.html) {
    throw new Error(`export html is required for format "${out.format}"`);
  }

  // sheets — required for csv/excel spreadsheet, optional for others
  if (payload.sheets !== undefined && payload.sheets !== null) {
    if (!Array.isArray(payload.sheets)) throw new Error('export sheets must be an array');
    if (payload.sheets.length > MAX_SHEETS_TABS) {
      throw new Error(`export sheets exceeds ${MAX_SHEETS_TABS} tab cap`);
    }
    const cleanSheets = [];
    for (let si = 0; si < payload.sheets.length; si++) {
      const sheet = payload.sheets[si];
      if (!sheet || typeof sheet !== 'object' || Array.isArray(sheet)) {
        throw new Error(`export sheets[${si}] must be an object`);
      }
      if (typeof sheet.name !== 'string' || !sheet.name.trim()) {
        throw new Error(`export sheets[${si}].name must be a non-empty string`);
      }
      const sheetName = sheet.name.normalize('NFC').trim().slice(0, 31); // Excel tab name cap
      if (!Array.isArray(sheet.rows)) {
        throw new Error(`export sheets[${si}].rows must be an array`);
      }
      if (sheet.rows.length > MAX_SHEET_ROWS) {
        throw new Error(`export sheets[${si}].rows exceeds ${MAX_SHEET_ROWS} row cap`);
      }
      const cleanRows = [];
      for (let ri = 0; ri < sheet.rows.length; ri++) {
        const row = sheet.rows[ri];
        if (!Array.isArray(row)) throw new Error(`export sheets[${si}].rows[${ri}] must be an array`);
        if (row.length > MAX_SHEET_COLS) {
          throw new Error(`export sheets[${si}].rows[${ri}] exceeds ${MAX_SHEET_COLS} column cap`);
        }
        const cleanRow = row.map((cell, ci) => {
          if (cell === null || cell === undefined) return '';
          if (typeof cell === 'number') {
            if (!Number.isFinite(cell)) return '';   // NaN/Infinity → blank
            return cell;
          }
          if (typeof cell !== 'string' && typeof cell !== 'boolean') {
            throw new Error(`export sheets[${si}].rows[${ri}][${ci}] must be string, number, boolean, or null`);
          }
          const s = String(cell);
          if (s.length > MAX_CELL_LENGTH) {
            throw new Error(`export sheets[${si}].rows[${ri}][${ci}] exceeds ${MAX_CELL_LENGTH} char cell cap`);
          }
          return s;
        });
        cleanRows.push(cleanRow);
      }
      cleanSheets.push({ name: sheetName, rows: cleanRows });
    }
    out.sheets = cleanSheets;
  }
  // FIX 1: require sheets for csv OR excel (regardless of kind — both the
  // spreadsheet excel path and the report excel path use _buildSpreadsheetML
  // which consumes data.sheets; sending html alone produces an empty workbook).
  if ((out.format === 'csv' || out.format === 'excel') && !out.sheets) {
    throw new Error(`export sheets is required for format "${out.format}"`);
  }

  // rangeLabel — optional human-readable date range string
  if (payload.rangeLabel !== undefined && payload.rangeLabel !== null) {
    if (typeof payload.rangeLabel !== 'string') throw new Error('export rangeLabel must be a string');
    const rl = payload.rangeLabel.normalize('NFC').trim().slice(0, 200);
    if (rl) out.rangeLabel = rl;
  }

  return out;
}

// ── Activity acknowledgement (migration 012) ─────────────────────────────────
// Run ids are minted server-side as `run_<uuid>` (scraper-runner._newRunId) but
// validated here as bounded OPAQUE ids — same posture as validateReleaseId —
// so the validator does not break if the mint format ever changes. They are
// only ever used as parameterized WHERE id IN (...) values.

const MAX_ACK_RUN_IDS = 200;

function _validateRunId(id, fieldName) {
  if (typeof id !== 'string') throw new Error(`${fieldName} must be a string`);
  const v = id.normalize('NFC');
  if (!v || v.length > 200) throw new Error(`${fieldName} invalid`);
  if (CONTROL_CHAR_RE.test(v) || /[/\\]/.test(v)) throw new Error(`${fieldName} invalid`);
  return v;
}

/**
 * Validate the payload for V2.ACTIVITY_ACK: { runIds: string[] }. Throws on
 * malformed input; returns sanitized { runIds }. The array is required,
 * non-empty, and capped so a renderer bug can't ship an unbounded IN (...).
 */
function validateActivityAckPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid activity ack payload');
  }
  const ids = payload.runIds;
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new Error('runIds must be a non-empty array');
  }
  if (ids.length > MAX_ACK_RUN_IDS) {
    throw new Error(`runIds may contain at most ${MAX_ACK_RUN_IDS} entries`);
  }
  return { runIds: ids.map((id, i) => _validateRunId(id, `runIds[${i}]`)) };
}

/**
 * Validate opts for V2.ACTIVITY_ACK_ALL_FAILED: { accountId?, before? }.
 * Returns sanitized { accountId?, before? } (absent keys omitted).
 *   accountId — optional artist scope; must pass validateAccountId.
 *   before    — optional exclusive started_at cutoff (full ISO timestamp);
 *               lets the renderer pin "dismiss all" to the snapshot it showed
 *               so a failure landing mid-click isn't silently swallowed.
 */
function validateActivityAckAllOpts(opts) {
  if (opts == null) return {};
  if (typeof opts !== 'object' || Array.isArray(opts)) {
    throw new Error('Invalid activity ackAllFailed opts');
  }
  const out = {};
  if (opts.accountId !== undefined && opts.accountId !== null) {
    validateAccountId(opts.accountId);
    out.accountId = opts.accountId;
  }
  if (opts.before !== undefined && opts.before !== null) {
    const b = opts.before;
    if (typeof b !== 'string' || b.length > 40) throw new Error('before must be an ISO timestamp string');
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(b) || Number.isNaN(new Date(b).getTime())) {
      throw new Error('before must be an ISO timestamp string');
    }
    out.before = b;
  }
  return out;
}

// ── Health IPC (release 3.6, migration 013) ───────────────────────────────────

const VALID_HEALTH_FILTERS = new Set(['all', 'failures', 'imports', 'system']);
const MAX_HEALTH_ACK_IDS = 200;
const MAX_FIX_IDS = 100;

/**
 * Validate opts for storage:census.
 *
 * The census takes no caller-supplied paths on purpose — the directory it walks
 * is always app.getPath('userData'), resolved in the main process. Accepting a
 * path here would turn an on-demand disk report into an arbitrary-filesystem
 * reader. The only knob is `includeOther`, which suppresses the per-entry list
 * of the owner's loose files (their names are the only PII-ish thing in the
 * result) while still reporting the bucket's totals.
 *
 * Returns sanitized { includeOther: boolean }.
 */
function validateStorageCensusOpts(opts) {
  if (opts == null) return { includeOther: true };
  if (typeof opts !== 'object' || Array.isArray(opts)) throw new Error('Invalid storage census opts');
  if (opts.includeOther !== undefined && typeof opts.includeOther !== 'boolean') {
    throw new Error('storage census includeOther must be a boolean');
  }
  return { includeOther: opts.includeOther !== false };
}

/**
 * Validate opts for storage:pruneBackups.
 *
 * Deliberately argument-free: the retention policy (which files match, how many
 * are kept) lives in electron/v2/db/backup.js and is NOT parameterizable from
 * the renderer. A `keep` argument crossing the IPC boundary would let a
 * renderer bug delete every snapshot on disk.
 */
function validateStoragePruneOpts(opts) {
  if (opts == null) return {};
  if (typeof opts !== 'object' || Array.isArray(opts)) throw new Error('Invalid storage prune opts');
  if (Object.keys(opts).length > 0) {
    throw new Error('storage:pruneBackups takes no options — retention policy is fixed in the main process');
  }
  return {};
}

/**
 * Validate opts for v2:health:load.
 * Returns sanitized { accountId?, filter?, limit? }.
 */
function validateHealthLoadOpts(opts) {
  if (opts == null) return {};
  if (typeof opts !== 'object' || Array.isArray(opts)) throw new Error('Invalid health load opts');
  const out = {};
  if (opts.accountId !== undefined && opts.accountId !== null) {
    validateAccountId(opts.accountId);
    out.accountId = opts.accountId;
  }
  if (opts.filter !== undefined && opts.filter !== null) {
    if (!VALID_HEALTH_FILTERS.has(opts.filter)) {
      throw new Error(`health filter must be one of: ${[...VALID_HEALTH_FILTERS].join(', ')}`);
    }
    out.filter = opts.filter;
  }
  if (opts.limit !== undefined && opts.limit !== null) {
    const lim = opts.limit;
    if (!Number.isInteger(lim) || lim < 1 || lim > 500) {
      throw new Error('health limit must be an integer between 1 and 500');
    }
    out.limit = lim;
  }
  return out;
}

/**
 * Validate payload for v2:health:ackEvents: { ids: string[] }.
 * Throws on malformed input; returns sanitized { ids }.
 */
function validateHealthAckEventsPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid health ackEvents payload');
  }
  const ids = payload.ids;
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new Error('ids must be a non-empty array');
  }
  if (ids.length > MAX_HEALTH_ACK_IDS) {
    throw new Error(`ids may contain at most ${MAX_HEALTH_ACK_IDS} entries`);
  }
  return { ids: ids.map((id, i) => _validateRunId(id, `ids[${i}]`)) };
}

/**
 * Validate opts for v2:health:ackAll: { before?: string, accountId?: string }.
 * Returns sanitized { before?, accountId? } (absent keys omitted).
 * before must be an ISO timestamp when present. accountId, when present, must
 * be a valid account id (HLTH-02: scopes "Dismiss all" to one artist; omitted
 * accountId preserves the prior workspace-wide behavior).
 */
function validateHealthAckAllOpts(opts) {
  if (opts == null) return {};
  if (typeof opts !== 'object' || Array.isArray(opts)) {
    throw new Error('Invalid health ackAll opts');
  }
  const out = {};
  if (opts.before !== undefined && opts.before !== null) {
    const b = opts.before;
    if (typeof b !== 'string' || b.length > 40) throw new Error('before must be an ISO timestamp string');
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(b) || Number.isNaN(new Date(b).getTime())) {
      throw new Error('before must be an ISO timestamp string');
    }
    out.before = b;
  }
  if (opts.accountId !== undefined && opts.accountId !== null) {
    validateAccountId(opts.accountId);
    out.accountId = opts.accountId;
  }
  return out;
}

// ---------------------------------------------------------------------------
// S9 backend units B4 / B2 — single-service read opts.
//
// Both channels read ONE service's own proprietary metric out of an existing
// JSON payload (Spotify super listeners; Twitch viewers/is_live). Neither takes
// a platform argument by design — the platform is baked into the channel — so
// the only thing a renderer may steer is WHICH connection of that one service
// (compound keys: 'spotify_2', 'twitch_2') and, for the Spotify series, how far
// back to look. A connectionKey is checked against the service's own prefix so
// a renderer cannot use this channel to read some other platform's rows.
// ---------------------------------------------------------------------------

function _validateConnectionKey(value, base, label) {
  if (typeof value !== 'string') throw new Error(`Invalid ${label} connectionKey`);
  const key = value.trim();
  if (!PLATFORM_RE.test(key)) throw new Error(`Invalid ${label} connectionKey`);
  if (key !== base && !key.startsWith(`${base}_`)) throw new Error(`Invalid ${label} connectionKey`);
  return key;
}

/**
 * Validate opts for v2:spotifySuperListeners:load — { rangeDays?, connectionKey? }.
 *   rangeDays     — 0 / 'all' / null all mean "the whole history"; otherwise an
 *                   integer 1..36500 (mirrors validateTrendsOpts' bound).
 *   connectionKey — a spotify-family platform_key ('spotify', 'spotify_2', …).
 */
function validateSuperListenersOpts(opts) {
  if (opts == null) return {};
  if (typeof opts !== 'object' || Array.isArray(opts)) throw new Error('Invalid super listeners opts');
  const out = {};
  if (opts.rangeDays !== undefined) {
    const v = opts.rangeDays;
    if (v === 'all' || v === null) {
      out.rangeDays = 0;
    } else if (Number.isInteger(v) && v >= 0 && v <= 36500) {
      out.rangeDays = v;
    } else {
      throw new Error('Invalid super listeners rangeDays');
    }
  }
  if (opts.connectionKey !== undefined && opts.connectionKey !== null) {
    out.connectionKey = _validateConnectionKey(opts.connectionKey, 'spotify', 'super listeners');
  }
  return out;
}

/**
 * Validate opts for v2:twitchPresence:load — { connectionKey? }. No range: the
 * whole capture set is 55 rows and the read is explicitly point-wise (S9 §8 —
 * no derived averages/trends), so there is no window to slice.
 */
function validateTwitchPresenceOpts(opts) {
  if (opts == null) return {};
  if (typeof opts !== 'object' || Array.isArray(opts)) throw new Error('Invalid twitch presence opts');
  const out = {};
  if (opts.connectionKey !== undefined && opts.connectionKey !== null) {
    out.connectionKey = _validateConnectionKey(opts.connectionKey, 'twitch', 'twitch presence');
  }
  return out;
}

/**
 * Validate opts for v2:coverage:load: { windowDays? }. accountId is a
 * separate positional arg on this channel (like sync/trendsHub/etc.), NOT
 * part of this opts bag — validated by validateAccountIdOpt below.
 * windowDays must be an integer between 1 and 365 (a year is a generous
 * outer bound; the UI default is 30). Absent/null → caller's own default.
 */
function validateCoverageOpts(opts) {
  if (opts == null) return {};
  if (typeof opts !== 'object' || Array.isArray(opts)) throw new Error('Invalid coverage load opts');
  const out = {};
  if (opts.windowDays !== undefined && opts.windowDays !== null) {
    const wd = opts.windowDays;
    if (!Number.isInteger(wd) || wd < 1 || wd > 365) {
      throw new Error('windowDays must be an integer between 1 and 365');
    }
    out.windowDays = wd;
  }
  return out;
}

/**
 * Validate opts for v2:comments:intel: { postId?, windowDays?, now? }.
 * postId (when present) must be a positive integer (posts.id, the SQLite
 * rowid — mirrors validatePostId's rule but OPTIONAL here since the channel
 * is account-wide by default and postId only adds the `perPost` scope).
 * windowDays: 1..365 (mirrors validateCoverageOpts' outer bound). now: a bare
 * 'YYYY-MM-DD' date or full ISO instant (mirrors validateBriefingOpts' now,
 * since loadCommentIntel threads it straight into isoDateNDaysBefore/date
 * slicing exactly like loadCoverage/loadBriefing).
 */
function validateCommentsIntelOpts(opts) {
  if (opts == null) return {};
  if (typeof opts !== 'object' || Array.isArray(opts)) throw new Error('Invalid comments intel opts');
  const out = {};
  if (opts.postId !== undefined && opts.postId !== null) {
    if (!Number.isInteger(opts.postId) || opts.postId <= 0) {
      throw new Error('postId must be a positive integer');
    }
    out.postId = opts.postId;
  }
  const windowDays = _validateWindowDays(opts.windowDays, 'comments intel windowDays', 365);
  if (windowDays !== undefined) out.windowDays = windowDays;
  const now = _validateNowInstantOpt(opts.now);
  if (now !== undefined) out.now = now;
  // S9 U6 B: opt-in per-platform comment-depth-by-week block. Strict boolean —
  // absent/false leaves the existing response shape byte-identical (pinned).
  if (opts.depth !== undefined && opts.depth !== null) {
    if (typeof opts.depth !== 'boolean') throw new Error('depth must be a boolean');
    if (opts.depth) out.depth = true;
  }
  return out;
}

/**
 * Validate opts for v2:pitchRoi:load: { now? }. now: a bare 'YYYY-MM-DD' date
 * or full ISO instant (mirrors validateCommentsIntelOpts'/validateBriefingOpts'
 * now — loadPitchRoi threads it straight into its aging-board day-diff math,
 * same shape as loadCoverage/loadBriefing/loadCommentIntel).
 */
function validatePitchRoiOpts(opts) {
  if (opts == null) return {};
  if (typeof opts !== 'object' || Array.isArray(opts)) throw new Error('Invalid pitch ROI opts');
  const out = {};
  const now = _validateNowInstantOpt(opts.now);
  if (now !== undefined) out.now = now;
  return out;
}

/**
 * Validate opts for v2:observations:load: { subjectLimit? }. accountId is a
 * separate positional arg on this channel (like coverage/sync/trendsHub), NOT
 * part of this opts bag — validated by validateAccountIdOpt below.
 *
 * `subjectLimit` caps the per-subject roster the read returns. The read model
 * clamps it to its own MAX_SUBJECT_LIMIT as well, so this bound is the
 * BOUNDARY's refusal of an absurd request, not the only guard — an unbounded
 * roster on the writer's Mac is thousands of rows crossing IPC.
 */
function validateObservationsOpts(opts) {
  if (opts == null) return {};
  if (typeof opts !== 'object' || Array.isArray(opts)) throw new Error('Invalid observations load opts');
  const out = {};
  if (opts.subjectLimit !== undefined && opts.subjectLimit !== null) {
    const limit = opts.subjectLimit;
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new Error('subjectLimit must be an integer between 1 and 500');
    }
    out.subjectLimit = limit;
  }
  return out;
}

/**
 * Validate an OPTIONAL accountId positional arg (null/undefined → workspace-
 * wide scope; a non-null value must be a real UUID). Distinct from
 * validateAccountId, which REQUIRES a valid id — several V2 channels (coverage,
 * health) are legitimately account-agnostic by default.
 */
function validateAccountIdOpt(id) {
  if (id === undefined || id === null) return null;
  validateAccountId(id);
  return id;
}

/**
 * Validate payload for v2:fixes:deleteReleases: { accountId, releaseIds }.
 * releaseIds: non-empty string array, cap MAX_FIX_IDS.
 */
function validateDeleteReleasesPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid deleteReleases payload');
  }
  validateAccountId(payload.accountId);
  const ids = payload.releaseIds;
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new Error('releaseIds must be a non-empty array');
  }
  if (ids.length > MAX_FIX_IDS) {
    throw new Error(`releaseIds may contain at most ${MAX_FIX_IDS} entries`);
  }
  return {
    accountId: payload.accountId,
    releaseIds: ids.map((id, i) => validateReleaseId(id, `releaseIds[${i}]`)),
  };
}

/**
 * Validate payload for v2:fixes:deletePitchRows: { accountId, pitchIds }.
 * pitchIds: non-empty array of numbers (or numeric strings), cap MAX_FIX_IDS.
 */
function validateDeletePitchRowsPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid deletePitchRows payload');
  }
  validateAccountId(payload.accountId);
  const raw = payload.pitchIds;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('pitchIds must be a non-empty array');
  }
  if (raw.length > MAX_FIX_IDS) {
    throw new Error(`pitchIds may contain at most ${MAX_FIX_IDS} entries`);
  }
  const ids = raw.map((id, i) => {
    const n = typeof id === 'string' ? parseInt(id, 10) : id;
    if (!Number.isInteger(n) || n <= 0) throw new Error(`pitchIds[${i}] must be a positive integer`);
    return n;
  });
  return { accountId: payload.accountId, pitchIds: ids };
}

/**
 * Validate payload for v2:fixes:reassignPitchRows:
 * { fromAccountId, toAccountId, pitchIds }.
 */
function validateReassignPitchRowsPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid reassignPitchRows payload');
  }
  validateAccountId(payload.fromAccountId);
  validateAccountId(payload.toAccountId);
  const raw = payload.pitchIds;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('pitchIds must be a non-empty array');
  }
  if (raw.length > MAX_FIX_IDS) {
    throw new Error(`pitchIds may contain at most ${MAX_FIX_IDS} entries`);
  }
  const ids = raw.map((id, i) => {
    const n = typeof id === 'string' ? parseInt(id, 10) : id;
    if (!Number.isInteger(n) || n <= 0) throw new Error(`pitchIds[${i}] must be a positive integer`);
    return n;
  });
  return { fromAccountId: payload.fromAccountId, toAccountId: payload.toAccountId, pitchIds: ids };
}

// ── 1.6 B5 Tools (correct a number, pitch delete undo) ───────────────────────
const TOOL_METRICS = new Set(['followers', 'following', 'total_posts', 'monthly_listeners', 'listeners']);
const TOOL_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TOOL_PLATFORM_KEY_RE = /^[a-z][a-z0-9_]{0,63}$/;
const TOOL_MAX_TEXT = 500;

function _toolPlain(payload, name) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(`Invalid ${name} payload`);
  }
  return payload;
}
function _toolText(v, max, label) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string') throw new Error(`${label} must be a string`);
  const t = v.trim();
  if (t.length > max) throw new Error(`${label} is too long`);
  return t || null;
}

/** v2:tools:correctNumber — { accountId, platformKey, metric, subjectDate, correctedValue, actor?, reason? } */
function validateCorrectNumberPayload(payload) {
  const p = _toolPlain(payload, 'correctNumber');
  validateAccountId(p.accountId);
  if (typeof p.platformKey !== 'string' || !TOOL_PLATFORM_KEY_RE.test(p.platformKey)) throw new Error('Invalid platformKey');
  if (!TOOL_METRICS.has(p.metric)) throw new Error('Invalid metric');
  if (typeof p.subjectDate !== 'string' || !TOOL_DATE_RE.test(p.subjectDate)) throw new Error('subjectDate must be YYYY-MM-DD');
  const n = typeof p.correctedValue === 'string' && p.correctedValue.trim() !== '' ? Number(p.correctedValue) : p.correctedValue;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1e13) throw new Error('correctedValue must be a non-negative number');
  return {
    accountId: p.accountId, platformKey: p.platformKey, metric: p.metric, subjectDate: p.subjectDate,
    correctedValue: n,
    actor: _toolText(p.actor, 128, 'actor') || 'owner',
    reason: _toolText(p.reason, TOOL_MAX_TEXT, 'reason'),
  };
}

/** v2:tools:undoCorrection — { id, actor? } */
function validateUndoCorrectionPayload(payload) {
  const p = _toolPlain(payload, 'undoCorrection');
  const id = typeof p.id === 'string' ? parseInt(p.id, 10) : p.id;
  if (!Number.isInteger(id) || id <= 0) throw new Error('id must be a positive integer');
  return { id, actor: _toolText(p.actor, 128, 'actor') || 'owner' };
}

/** v2:tools:listCorrections — { accountId } */
function validateListCorrectionsPayload(payload) {
  const p = _toolPlain(payload, 'listCorrections');
  validateAccountId(p.accountId);
  return { accountId: p.accountId };
}

// ── 1.6 B5 Tools: merge duplicate artists / move an account ──────────────────
const TOOL_PLAN_KEY_RE = /^[a-f0-9]{8,64}$/;
function _toolPlanKey(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !TOOL_PLAN_KEY_RE.test(v)) throw new Error('Invalid planKey');
  return v;
}
function _toolPair(p) {
  validateAccountId(p.fromId);
  validateAccountId(p.toId);
  if (p.fromId === p.toId) throw new Error('Pick two different artists');
}

/** v2:tools:previewMerge / mergeArtists — { fromId, toId, planKey? } (fromId merges INTO toId) */
function validateMergeArtistsPayload(payload) {
  const p = _toolPlain(payload, 'mergeArtists');
  _toolPair(p);
  return { fromId: p.fromId, toId: p.toId, planKey: _toolPlanKey(p.planKey) };
}

/** v2:tools:previewMoveAccount / moveAccount — { fromId, toId, platformKey, planKey? } */
function validateMoveAccountPayload(payload) {
  const p = _toolPlain(payload, 'moveAccount');
  _toolPair(p);
  if (typeof p.platformKey !== 'string' || !TOOL_PLATFORM_KEY_RE.test(p.platformKey)) throw new Error('Invalid platformKey');
  return { fromId: p.fromId, toId: p.toId, platformKey: p.platformKey, planKey: _toolPlanKey(p.planKey) };
}

/** v2:tools:undoArtistTool — { undoToken } */
function validateArtistToolUndoPayload(payload) {
  const p = _toolPlain(payload, 'undoArtistTool');
  if (typeof p.undoToken !== 'string' || !/^[a-f0-9]{8,64}$/.test(p.undoToken)) throw new Error('Invalid undoToken');
  return { undoToken: p.undoToken };
}

/** v2:tools:artistToolHistory — { accountId } */
function validateArtistToolHistoryPayload(payload) {
  const p = _toolPlain(payload, 'artistToolHistory');
  validateAccountId(p.accountId);
  return { accountId: p.accountId };
}

/** v2:fixes:restorePitchRows — { undoToken } */
function validateRestorePitchRowsPayload(payload) {
  const p = _toolPlain(payload, 'restorePitchRows');
  if (typeof p.undoToken !== 'string' || !/^[a-f0-9]{8,64}$/.test(p.undoToken)) throw new Error('Invalid undoToken');
  return { undoToken: p.undoToken };
}

// ── Team & Devices relay sync ────────────────────────────────────────────────
const TEAM_MODE_VALUES = new Set(['create-org', 'join-org']);
const MAX_TEAM_EMAIL = 320;
const MAX_TEAM_LABEL = 64;
const MAX_TEAM_INVITE_CODE = 512;

function _assertPlainTeamPayload(payload, label) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(`${label} must be an object`);
  }
  for (const key of ['__proto__', 'prototype', 'constructor']) {
    if (Object.prototype.hasOwnProperty.call(payload, key)) {
      throw new Error(`Forbidden team key: ${key}`);
    }
  }
}

function _validateTeamUuid(value, fieldName) {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new Error(`${fieldName} must be a valid UUID`);
  }
  return value;
}

function validateTeamPairBegin(payload) {
  _assertPlainTeamPayload(payload, 'team pair begin payload');
  const mode = payload.mode == null ? 'join-org' : String(payload.mode);
  if (!TEAM_MODE_VALUES.has(mode)) {
    throw new Error('team pair mode must be create-org or join-org');
  }
  const hasEmail = payload.email != null && String(payload.email).trim() !== '';
  const email = hasEmail
    ? String(payload.email).normalize('NFC').trim().toLowerCase()
    : null;
  if (email != null) {
    if (email.length > MAX_TEAM_EMAIL || CONTROL_CHAR_RE.test(email)) {
      throw new Error('team pair email is invalid');
    }
    if (email.indexOf('@') <= 0 || email.indexOf('@') !== email.lastIndexOf('@') || email.endsWith('@')) {
      throw new Error('team pair email must contain exactly one @');
    }
  }
  const inviteCode = payload.inviteCode == null
    ? null
    : String(payload.inviteCode).normalize('NFC').trim();
  if (inviteCode != null && (!inviteCode || inviteCode.length > MAX_TEAM_INVITE_CODE || CONTROL_CHAR_RE.test(inviteCode))) {
    throw new Error('team inviteCode is invalid');
  }
  return {
    ...(email != null ? { email } : {}),
    mode,
    ...(inviteCode != null ? { inviteCode } : {}),
  };
}

function validateTeamPairComplete(payload) {
  _assertPlainTeamPayload(payload, 'team pair complete payload');
  const challengeId = _validateTeamUuid(payload.challengeId, 'team challengeId');
  const rawLabel = payload.deviceLabel == null ? '' : payload.deviceLabel;
  const deviceLabel = _normalizeUserString(String(rawLabel), {
    maxLength: MAX_TEAM_LABEL,
    fieldName: 'team.deviceLabel',
  }).trim();
  if (!deviceLabel) throw new Error('team deviceLabel is required');
  return { challengeId, deviceLabel };
}

function validateTeamSasConfirm(payload) {
  _assertPlainTeamPayload(payload, 'team sas confirm payload');
  return {
    challengeId: _validateTeamUuid(payload.challengeId, 'team challengeId'),
    match: !!payload.match,
  };
}

function validateTeamMemberRevoke(payload) {
  _assertPlainTeamPayload(payload, 'team member revoke payload');
  return { deviceId: _validateTeamUuid(payload.deviceId, 'team deviceId') };
}

function validateTeamJoinApprove(payload) {
  _assertPlainTeamPayload(payload, 'team join approve payload');
  return { joinRequestId: _validateTeamUuid(payload.joinRequestId, 'team joinRequestId') };
}

function validateTeamSyncOpts(opts) {
  if (opts == null) return null;
  _assertPlainTeamPayload(opts, 'team sync options');
  return { full: !!opts.full };
}

function validateTeamCoordOpts(opts) {
  if (opts == null) return null;
  _assertPlainTeamPayload(opts, 'team coordination options');
  if (opts.accountId == null || opts.accountId === '') return null;
  validateAccountId(opts.accountId);
  return { accountId: opts.accountId };
}

// { email, password } for team:signin. The password is accepted ONLY to hand to
// Supabase Auth; it must never be logged or echoed back in the response.
function validateTeamSignIn(payload) {
  _assertPlainTeamPayload(payload, 'team sign-in payload');
  const email = String(payload.email == null ? '' : payload.email).normalize('NFC').trim().toLowerCase();
  if (!email || email.length > MAX_TEAM_EMAIL || CONTROL_CHAR_RE.test(email)) {
    throw new Error('team sign-in email is invalid');
  }
  if (email.indexOf('@') <= 0 || email.indexOf('@') !== email.lastIndexOf('@') || email.endsWith('@')) {
    throw new Error('team sign-in email must contain exactly one @');
  }
  const password = typeof payload.password === 'string' ? payload.password : '';
  if (!password || password.length > 1024) {
    throw new Error('team sign-in password must be a non-empty string (max 1024 chars)');
  }
  return { email, password };
}

// ── Capture Window (3.6) ──────────────────────────────────────────────────────
// The 7 capture platforms are a CLOSED set (electron/capture/contract.js).
// Hard-coded here rather than required from electron/capture to keep validate
// dependency-free; the capture-ipc test pins the two lists against each other.
const CAPTURE_PLATFORMS = new Set([
  'spotify', 'apple', 'amazon', 'pandora', 'groover', 'submithub', 'dailyplaylists',
]);
const MAX_CREDENTIAL_FIELD = 300;

function validateCapturePlatform(platform) {
  if (typeof platform !== 'string' || !CAPTURE_PLATFORMS.has(platform.toLowerCase())) {
    throw new Error('Invalid capture platform');
  }
  return platform.toLowerCase();
}

// { platform, username, password } for capture:creds:save. The password is
// accepted here ONLY to be handed straight to the safeStorage-encrypted
// secret store — it must never be logged or echoed back in the response.
function validateCaptureCredsPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('capture creds payload must be an object');
  }
  const platform = validateCapturePlatform(payload.platform);
  const username = typeof payload.username === 'string' ? payload.username.normalize('NFC').trim() : '';
  const password = typeof payload.password === 'string' ? payload.password : '';
  if (!username || username.length > MAX_CREDENTIAL_FIELD) {
    throw new Error('capture creds username must be a non-empty string (max 300 chars)');
  }
  if (CONTROL_CHAR_RE.test(username)) throw new Error('capture creds username contains control characters');
  if (!password || password.length > MAX_CREDENTIAL_FIELD) {
    throw new Error('capture creds password must be a non-empty string (max 300 chars)');
  }
  return { platform, username, password };
}

// Optional themeVars for capture:open — the renderer snapshots its RESOLVED
// theme tokens (getComputedStyle) so the companion panel can match the live
// theme. Keys are a CLOSED allowlist (lockstep with the snapshot list in
// renderer/social/screens/sync/handlers.js); values must look like plain CSS
// color/keyword tokens — semicolons, colons (url schemes), braces, and
// anything else CSS-smuggleable fail the grammar. Bad keys/values are dropped
// INDIVIDUALLY (sanitize, never throw): a partial theme beats no theme.
const CAPTURE_THEME_KEYS = new Set([
  '--bg', '--bg-2', '--bg-3', '--surface', '--surface-2',
  '--border', '--border-2', '--text', '--text-2', '--text-3',
  '--accent', '--accent-2', '--accent-tint', '--accent-tint-2', '--accent-ink',
  '--good', '--good-ink', '--warn', '--warn-ink', '--bad', '--bad-ink',
  '--info', '--info-ink', '--card-bg', '--card-border', '--scrim',
]);
const CAPTURE_THEME_VALUE_RE = /^[a-z0-9 #%.,()\/-]+$/i;
const MAX_THEME_VALUE = 80;

function validateCaptureThemeVars(themeVars) {
  if (themeVars == null || typeof themeVars !== 'object' || Array.isArray(themeVars)) return null;
  const out = {};
  for (const [key, value] of Object.entries(themeVars)) {
    if (!CAPTURE_THEME_KEYS.has(key)) continue;
    if (typeof value !== 'string') continue;
    const v = value.trim();
    if (!v || v.length > MAX_THEME_VALUE) continue;
    if (!CAPTURE_THEME_VALUE_RE.test(v)) continue;
    out[key] = v;
  }
  return Object.keys(out).length > 0 ? out : null;
}

module.exports = {
  UUID_RE,
  PLATFORM_RE,
  VALID_COMPARE_PERIODS,
  ALLOWED_SETTINGS_KEYS,
  ALLOWED_CSV_SERVICES,
  ALLOWED_CSV_FORMATS,
  EXPORT_FORMAT_INDEX,
  VALID_REPORT_FORMATS,
  VALID_SS_FORMATS,
  VALID_SS_RANGES,
  validateAccountId,
  validatePlatform,
  validateCancelPlatform,
  validateSender,
  setRendererUrl,
  validateAccountPayload,
  validateSessionHandle,
  validateSettingsPatch,
  validateConnectionsMetaSave,
  validateConnectionsClientSave,
  validateMetaOauthStart,
  validateMetaOauthSave,
  validateTiktokOauthStart,
  validateOauthFlowId,
  validatePostHistoryOpts,
  validateCohortTrajectoriesOpts,
  validateTrendsOpts,
  validateTrendsHubOpts,
  validateImpactOpts,
  IMPACT_BATCH_MAX,
  validateLeadLagOpts,
  validateDriversOpts,
  validateBriefingOpts,
  validateTimelineOpts,
  validateDashboardOpts,
  validateDiscographyOpts,
  validateAsOfDate,
  validatePersonaPayload,
  validateOrgIdentityPayload,
  validateAssignPlatformPayload,
  validateReleaseId,
  validateReleaseGroupPayload,
  validatePostId,
  validatePersonaIdOpt: _normalizePersonaId,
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
  validateExportHistoryListOpts,
  validateExportSavePayload,
  validateActivityAckPayload,
  validateActivityAckAllOpts,
  validateCapturePlatform,
  validateCaptureCredsPayload,
  validateCaptureThemeVars,
  CAPTURE_PLATFORMS,
  CAPTURE_THEME_KEYS,
  // Health IPC (release 3.6)
  validateHealthLoadOpts,
  validateHealthAckEventsPayload,
  validateHealthAckAllOpts,
  validateCoverageOpts,
  // S9 B4 / B2 — single-service read opts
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
  validateTeamPairBegin,
  validateTeamPairComplete,
  validateTeamSasConfirm,
  validateTeamMemberRevoke,
  validateTeamJoinApprove,
  validateTeamSyncOpts,
  validateTeamCoordOpts,
  validateTeamSignIn,
  ALLOWED_EXPORT_KINDS,
  ALL_EXPORT_FORMATS,
  MAX_ACCOUNT_NAME,
  MAX_PERSONA_NAME,
  MAX_USERNAME,
  MAX_URL,
  MAX_SETTINGS_STRING,
  MAX_MILESTONE_LABEL,
  MAX_ORG_NAME,
  // Saved report compositions (migration 048)
  validateCompositionId,
  validateCompositionName,
  validateCompositionPayload,
  validateCompositionPatch,
  validateComposeRequest,
  // Saved investigations (migration 047)
  validateInvestigationId,
  validateInvestigationName,
  validateInvestigationPayload,
  MAX_INVESTIGATION_NAME,
  // Settings › Data & storage census + on-demand backup retention
  validateStorageCensusOpts,
  validateStoragePruneOpts,
};
