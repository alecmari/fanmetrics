'use strict';

// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

// ─────────────────────────────────────────────────────────────────────────────
// api-identity — WU-B11 completion (the missing scraper-runner wiring)
// ─────────────────────────────────────────────────────────────────────────────
// The official-API scrapers dispatch on identity fields that must arrive via
// scraperConfig.platform:
//   • src/scrapers/instagram.js  → config.platform.assetId (+ igUserId)
//   • src/scrapers/facebook.js   → config.platform.assetId (+ pageId)
//   • src/scrapers/tiktok.js     → config.platform.openId
// but accounts.json platform entries only carry { enabled, username } — nothing
// ever supplied those fields, so the API paths were UNREACHABLE in production
// even with valid tokens in the secret store ("supplied by scraper-runner
// scraperConfig build after wiring WU-B11" — this module is that wiring).
//
// Resolution law (data-safety first — NEVER guess across artists):
//   1. Only entries whose persisted `accountId` matches the scraped account are
//      candidates. Entries without a linkage (legacy pastes) are IGNORED — the
//      scrape falls back to the legacy path exactly as before, never to another
//      artist's asset.
//   2. A single candidate wins. Multiple candidates (e.g. instagram AND
//      instagram_2 both connected for one artist) are disambiguated by matching
//      the account's platform username against the entry's igUsername (meta) —
//      when still ambiguous, resolve to null (honest no-dispatch) rather than
//      risk attributing one account's data to another.
//   3. NEVER throws; every failure (store unavailable, bad namespace, missing
//      electron) resolves to null so scraper-runner's legacy path is untouched.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @param {object} args
 * @param {string} args.basePlatform  'instagram' | 'facebook' | 'tiktok' | ...
 * @param {string} args.accountId    artist account UUID being scraped
 * @param {string|null} [args.username]  the account's handle for this platform
 *   (accounts.json platformConfig.username) — used only for disambiguation.
 * @param {string|null} [args.platformKey]  the platform ROW being scraped
 *   ('tiktok', 'tiktok_2', …) — TikTok linked-account disambiguation (2026-09-01).
 * @param {object} [deps]  test injection { secretStore }
 * @returns {{assetId:string, igUserId:(string|null)}
 *          |{assetId:string, pageId:string}
 *          |{openId:string}
 *          |null}
 */
function resolveApiIdentity(args, deps = {}) {
  const basePlatform = args && args.basePlatform;
  const accountId = args && args.accountId;
  const username = (args && typeof args.username === 'string' && args.username)
    ? args.username.replace(/^@/, '').toLowerCase()
    : null;
  if (!basePlatform || !accountId) return null;

  let store = deps.secretStore;
  if (!store) {
    try {
      // Lazy require — resolves the electron-backed default singleton in the
      // main process; in a bare node:test process this throws on first read
      // and we resolve null below.
      // eslint-disable-next-line global-require
      store = require('../store/secret-store');
    } catch (_) {
      return null;
    }
  }

  try {
    if (basePlatform === 'instagram' || basePlatform === 'facebook') {
      return _resolveMeta(store, basePlatform, accountId, username);
    }
    if (basePlatform === 'tiktok') {
      return _resolveTiktok(store, accountId, args && args.platformKey);
    }
    return null;
  } catch (_) {
    return null;
  }
}

function _resolveMeta(store, basePlatform, accountId, username) {
  const ns = store.getNamespace('meta') || {};
  const candidates = [];
  for (const key of Object.keys(ns)) {
    if (key === 'client') continue;
    const entry = ns[key];
    if (!entry || typeof entry !== 'object') continue;
    // Must carry a usable credential (OAuth page token or legacy SU token).
    if (!entry.pageAccessToken && !entry.systemUserToken) continue;
    // STRICT artist linkage — see resolution law (1).
    if (entry.accountId !== accountId) continue;
    // Sub-platform match: persisted `platform` field wins; fall back to the
    // CONN-1 heuristic (igUserId → instagram, pageId-only → facebook).
    const entryPlatform = (entry.platform === 'facebook' || entry.platform === 'instagram')
      ? entry.platform
      : (entry.igUserId ? 'instagram' : (entry.pageId ? 'facebook' : 'instagram'));
    if (entryPlatform !== basePlatform) continue;
    candidates.push({ key, entry });
  }

  let chosen = null;
  if (candidates.length === 1) {
    chosen = candidates[0];
  } else if (candidates.length > 1 && username) {
    // Disambiguate by IG handle (meta OAuth entries persist igUsername).
    const matches = candidates.filter((c) =>
      typeof c.entry.igUsername === 'string' &&
      c.entry.igUsername.replace(/^@/, '').toLowerCase() === username);
    if (matches.length === 1) chosen = matches[0];
  }
  if (!chosen) return null;

  if (basePlatform === 'instagram') {
    return { assetId: chosen.key, igUserId: chosen.entry.igUserId || null };
  }
  return { assetId: chosen.key, pageId: chosen.entry.pageId || chosen.key };
}

function _resolveTiktok(store, accountId, platformKey) {
  const ns = store.getNamespace('tiktok') || {};
  const candidates = [];
  for (const key of Object.keys(ns)) {
    if (key === 'client') continue;
    const entry = ns[key];
    if (!entry || typeof entry !== 'object' || !entry.refreshToken) continue;
    if (entry.accountId !== accountId) continue;
    candidates.push({ openId: key, platformKey: typeof entry.platformKey === 'string' ? entry.platformKey : null });
  }
  if (candidates.length === 0) return null;

  // Linked accounts (2026-09-01): one artist, two TikTok personas, two
  // open_ids. Each entry records the platform row it was connected FROM
  // ('tiktok' / 'tiktok_2'), so the row being scraped picks its own entry.
  //   1. exactly one entry tagged with THIS row's key → it;
  //   2. the base row and exactly one UNTAGGED entry (connected before the tag
  //      existed) → it — a legacy primary keeps working beside a tagged second;
  //   3. a lone candidate → it (the pre-2026-09-01 rule, unchanged);
  //   4. anything still ambiguous → null (honest no-dispatch, never a guess
  //      that could book one persona's numbers under the other).
  const wanted = (typeof platformKey === 'string' && /^tiktok(_\d+)?$/.test(platformKey)) ? platformKey : null;
  if (wanted) {
    const tagged = candidates.filter((c) => c.platformKey === wanted);
    if (tagged.length === 1) return { openId: tagged[0].openId };
    if (tagged.length > 1) return null;
    if (wanted === 'tiktok') {
      const untagged = candidates.filter((c) => c.platformKey === null);
      if (untagged.length === 1) return { openId: untagged[0].openId };
      if (untagged.length > 1) return null;
    }
    // A suffixed row with no entry of its own must NOT inherit the primary's.
    if (wanted !== 'tiktok') return null;
  }
  return candidates.length === 1 ? { openId: candidates[0].openId } : null;
}

module.exports = { resolveApiIdentity };
