'use strict';

/**
 * setup-profile.js
 *
 * Safe, shareable export/import of an artist workspace setup.
 *
 * Exports a JSON bundle containing:
 *   - artists (id, name, platform handles/URLs/page IDs, enabled flags)
 *   - non-secret schedule settings (auto-scrape on/off, hour, per-artist
 *     inclusion map)
 *
 * Excludes by design:
 *   - API tokens (apifyToken, youtubeApiKey)
 *   - Browser sessions / cookies
 *   - Analytics data, post history, comments
 *   - Anything derived from the local filesystem layout
 *
 * The same module powers the renderer buttons and the headless round-trip
 * validator in scripts/setup-profile-validate.js.
 */

const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const store = require('./store');
const { validateAccountPayload } = require('./shared/validate');

const SCHEMA = 'fanmetrics-setup-profile';
const SCHEMA_VERSION = 1;

// Which settings keys are safe to export. Explicitly-listed allowlist, NOT a
// denylist of known secrets — that way a future secret added to the settings
// schema won't silently get swept into exports.
const EXPORTABLE_SETTINGS_KEYS = Object.freeze([
  'autoScrapeEnabled',
  'autoScrapeHour',
  'autoScrapePerArtist',
  'uiTheme',
  'notificationsEnabled',
]);

// fix16 mop-up (edition-write-r2-6): a profile URL travels only as an
// http(s) URL with no credentials, no fragment and no credential-shaped or
// share-tracking query parameter (an id parameter such as Facebook's
// profile.php?id= stays). Anything else (javascript:, file:, garbage) is
// dropped rather than carried into a bundle or a signed edition.
// FU-BOOT: only https travels (a plain http profile link is upgraded, every
// other scheme dropped), and a parameter whose VALUE is token-shaped goes too,
// whatever its name.
// FU-BOOT rev1 (critic C7): also signed-URL names (X-Amz-*, credential,
// expires), Google OAuth (ya29.), GitLab (glpat-) and Slack app tokens; a
// path segment that is a JWT or an OAuth token drops the whole URL.
const UNSAFE_URL_PARAM = /token|secret|pass|session|sid$|key|auth|sig|code|csrf|jwt|bearer|nonce|credential|ticket|^x-amz-|^x-goog-|^expires$|^state$|^pw$|^igsh$|^si$|^utm_|^fbclid$/i;
const TOKEN_SHAPED_VALUE = /^(?:eyJ[\w-]{8,}|gh[pousr]_\w{8,}|github_pat_\w+|sk-[\w-]{8,}|[sr]k_(?:live|test)_\w{8,}|AQ[\w-]{16,}|xox[abpre]-[\w-]+|AKIA[0-9A-Z]{12,}|ASIA[0-9A-Z]{12,}|EAA[\w]{16,}|IGQ[\w-]{16,}|ya29\.[\w-]+|glpat-[\w-]{8,})/;
const TOKEN_SHAPED_SEGMENT = /^(?:eyJ[\w-]{8,}\.[\w-]+|ya29\.[\w-]+|glpat-[\w-]{8,}|gh[pousr]_\w{20,}|github_pat_\w+)/;
function _safeProfileUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let u;
  const text = raw.trim();
  try { u = new URL(text); } catch (_) {
    // A hand-typed or older-bundle URL without a scheme ('instagram.com/foo')
    // is a host and path, not something to drop (fix16 mop-up C3). Only a
    // string with no ':' before its first '/' is read that way.
    if (!/^[^:/\s]+\.[^:/\s]+(?:[/?#]|$)/.test(text)) return null;
    try { u = new URL(`https://${text}`); } catch (_e) { return null; }
  }
  if (u.protocol === 'http:') u.protocol = 'https:';
  if (u.protocol !== 'https:' || !u.hostname) return null;
  u.username = '';
  u.password = '';
  u.hash = '';
  let segments = [];
  try { segments = u.pathname.split('/').map((seg) => decodeURIComponent(seg)); } catch (_) { return null; }
  if (segments.some((seg) => TOKEN_SHAPED_SEGMENT.test(seg))) return null;
  for (const [name, value] of [...u.searchParams.entries()]) {
    if (UNSAFE_URL_PARAM.test(name) || TOKEN_SHAPED_VALUE.test(value)) u.searchParams.delete(name);
  }
  const out = u.toString();
  return out.startsWith('https://') ? out : null;
}

function _sanitizePlatforms(platforms) {
  const out = {};
  if (!platforms || typeof platforms !== 'object') return out;
  for (const [key, cfg] of Object.entries(platforms)) {
    if (!cfg || typeof cfg !== 'object') continue;
    const sanitized = { enabled: !!cfg.enabled };
    // Carry forward only user-visible identifier fields. Anything else
    // (cached API ids, backend metadata) is intentionally dropped so a bundle
    // always imports into a fresh state.
    if (typeof cfg.username === 'string' && cfg.username.trim()) sanitized.username = cfg.username.trim();
    const url = _safeProfileUrl(cfg.url);
    if (url) sanitized.url = url;
    if (typeof cfg.pageId === 'string' && cfg.pageId.trim()) sanitized.pageId = cfg.pageId.trim();
    out[key] = sanitized;
  }
  return out;
}

/**
 * Build a shareable bundle from current store state. Pure function of the
 * store; does not touch the filesystem beyond reading.
 */
function buildBundle() {
  const { accounts } = store.loadAccounts();
  const settings = store.loadSettings();

  const exportedAccounts = (Array.isArray(accounts) ? accounts : []).map((a) => ({
    // Preserve the source id so per-artist settings (autoScrapePerArtist) can
    // be mapped back on import. A fresh id is generated at import time; the
    // mapping is used only during that merge step.
    _sourceId: a.id,
    name: String(a.name || '').trim() || 'Untitled artist',
    platforms: _sanitizePlatforms(a.platforms),
  }));

  const exportedSettings = {};
  for (const key of EXPORTABLE_SETTINGS_KEYS) {
    if (settings && Object.prototype.hasOwnProperty.call(settings, key)) {
      exportedSettings[key] = settings[key];
    }
  }

  return {
    schema: SCHEMA,
    version: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    accounts: exportedAccounts,
    settings: exportedSettings,
  };
}

/**
 * Serialize the bundle to disk. Caller picks the path (typically from a
 * save dialog); we do not decide filename conventions here.
 */
function writeBundleToPath(targetPath, bundle) {
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(targetPath, JSON.stringify(bundle, null, 2), 'utf8');
  return { ok: true, path: targetPath, accounts: bundle.accounts.length };
}

function _validateBundle(bundle) {
  if (!bundle || typeof bundle !== 'object') return 'bundle is not an object';
  if (bundle.schema !== SCHEMA) return `unexpected schema "${bundle.schema}" (wanted "${SCHEMA}")`;
  if (!Number.isFinite(bundle.version) || bundle.version < 1) return 'invalid or missing version';
  if (bundle.version > SCHEMA_VERSION) return `bundle version ${bundle.version} is newer than this app supports (${SCHEMA_VERSION})`;
  if (!Array.isArray(bundle.accounts)) return 'accounts must be an array';
  return null;
}

/**
 * Merge a bundle into the current store. Strategy:
 *   - For each bundle account, match against existing accounts by NAME
 *     (case-insensitive). If a match exists, skip that account (import is
 *     additive — never overwrites live accounts). Otherwise create a new
 *     account with a fresh id and sanitized platforms.
 *   - Remap `autoScrapePerArtist` keys from bundle `_sourceId` to the new id.
 *   - Merge other allowlisted settings keys additively; never clobber a
 *     secret field (tokens aren't in the bundle anyway).
 */
async function applyBundle(bundle, opts = {}) {
  const err = _validateBundle(bundle);
  if (err) throw new Error(`setup-profile: ${err}`);

  const { accounts: existingAccounts } = store.loadAccounts();
  const existingNames = new Map(
    (existingAccounts || []).map((a) => [String(a.name || '').toLowerCase(), a])
  );

  const idMap = {}; // bundle._sourceId → new account id
  const created = [];
  const skipped = [];

  for (const incoming of bundle.accounts) {
    const key = String(incoming.name || '').toLowerCase();
    if (existingNames.has(key)) {
      skipped.push({ name: incoming.name, reason: 'duplicate name' });
      continue;
    }
    const newId = uuidv4();
    const platforms = _sanitizePlatforms(incoming.platforms);
    // Run the imported account through the same path-safety validation the
    // accounts:add IPC handler applies, so a poisoned bundle cannot smuggle a
    // traversal-bearing username/pageId past addAccount (it becomes a session
    // directory name). Fail safe: skip the bad account rather than abort import.
    let safe;
    try {
      safe = validateAccountPayload({ id: newId, name: incoming.name, platforms });
    } catch (e) {
      skipped.push({ name: incoming.name, reason: `invalid platform data: ${e.message}` });
      continue;
    }
    await store.addAccount(safe);
    idMap[incoming._sourceId] = newId;
    created.push({ id: newId, name: incoming.name, platformCount: Object.keys(safe.platforms).length });
  }

  // Merge allowlisted settings. Per-artist schedule map needs id remapping.
  const incomingSettings = (bundle.settings && typeof bundle.settings === 'object') ? bundle.settings : {};
  const patch = {};
  for (const key of EXPORTABLE_SETTINGS_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(incomingSettings, key)) continue;
    if (key === 'autoScrapePerArtist') {
      const src = incomingSettings[key];
      if (!src || typeof src !== 'object') continue;
      const current = (store.loadSettings().autoScrapePerArtist) || {};
      const merged = { ...current };
      for (const [srcId, enabled] of Object.entries(src)) {
        const mappedId = idMap[srcId];
        if (mappedId) merged[mappedId] = !!enabled;
      }
      patch[key] = merged;
    } else if (!opts.overwriteSettings) {
      // Only set scalar settings if the destination has none (never clobber
      // an existing user preference silently).
      const existingSettings = store.loadSettings();
      const destVal = existingSettings ? existingSettings[key] : undefined;
      if (destVal === undefined || destVal === null || destVal === '') {
        patch[key] = incomingSettings[key];
      }
    } else {
      patch[key] = incomingSettings[key];
    }
  }

  if (Object.keys(patch).length > 0) {
    await store.savePartialSettings(patch);
  }

  return {
    ok: true,
    created,
    skipped,
    settingsPatched: Object.keys(patch),
  };
}

module.exports = {
  SCHEMA,
  SCHEMA_VERSION,
  EXPORTABLE_SETTINGS_KEYS,
  buildBundle,
  writeBundleToPath,
  applyBundle,
  // PLAN-SYNC-1.7 U3: the edition roster sidecar reuses this allowlist.
  _sanitizePlatforms,
  _safeProfileUrl,
};
