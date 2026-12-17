'use strict';

// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

// ─────────────────────────────────────────────────────────────────────────────
// Token-keep-warm backstop — WU-B7 / TRACK-B-OAUTH.md §2.4 (M6)
// ─────────────────────────────────────────────────────────────────────────────
// Lazy-refresh-first is the PRIMARY mechanism (each client refreshes on demand
// inside getAccessToken). This job is the SCHEDULER BACKSTOP: it walks the
// secret-store for Google AND TikTok tokens and proactively refreshes any whose
// ACCESS token is inside the refresh-skew window AND that has not been refreshed
// in the last N days — so an artist who is not polled for a while does not let
// the refresh token go idle and expire (TikTok refresh ~365d; Google
// published-unverified tokens do not expire weekly but a long-idle channel
// should be touched). An expired refresh token = a hard lockout discovered only
// on the next manual poll, which is a reconnect-UX standing-law violation.
//
// HARD RULES (§2.4 M6):
//   • EVERY per-token refresh is wrapped so a single throw is LOGGED (via the
//     bootstrap log-redactor, which scrubs any secret) and SURVIVED — one
//     artist's failure never aborts the walk.
//   • The job reschedules itself regardless of outcome (the caller in main.js
//     drives it on the same daily timer as runScheduledScrapes; runOnce() here
//     is the unit of work and itself never throws).
//   • Transient (429/5xx/timeout) vs authoritative revocation (invalid_grant /
//     yt_reauth_required / tt_auth_required) are DISTINCT: a transient failure
//     keeps the cached token and does NOT emit a reconnect task; only a
//     revocation surfaces one. This job does not act on the distinction beyond
//     recording it — it never spawns a reconnect task itself (that is the poll
//     path's job); it just keeps tokens warm and reports a structured summary.
//   • NEVER logs a token value. It logs only { platform, key, outcome } where
//     `outcome` is a typed string and `key` is an opaque channel/open_id id.
//
// scheduler.js is used ONLY to compute the next fire time; NO job logic lives
// there. This module holds the walk; main.js owns registration + timer.
// ─────────────────────────────────────────────────────────────────────────────

const DEFAULT_STALE_AFTER_DAYS = 7;
// Refresh when the access token is within this window of expiry (mirrors the
// client TOKEN_REFRESH_SKEW but widened for a daily backstop so a token that
// would expire before tomorrow's tick is refreshed today).
const DEFAULT_SKEW_MS = 24 * 60 * 60 * 1000; // 24h

// TRANSITIONAL — TikTok-only refresh cadence (owner ruling 2026-07-30).
//
// This local refresh path exists ONLY while the desktop app holds TikTok tokens.
// Once server-side OAuth collection lands, tokens move to server custody
// (Supabase Vault + pg_cron, fixed twice-daily schedule) and local machines stop
// refreshing TikTok altogether — they receive collected data instead. At that
// point this constant, the TikTok branch of runOnce, and the minRemainingMs
// thread into the client are all deleted together. Listed on the Trailer
// Contract's per-platform unhook checklist alongside the scrapers
// (docs/alpha/INTERNAL-OPERATIONAL-PLAN.md).
//
// READ THE SEMANTICS BEFORE CHANGING THIS NUMBER. _isDue fires when
// `expiresAt - skewMs <= nowMs`, so the skew is HOW LONG BEFORE EXPIRY a token
// becomes due — it is not the renewal interval. TikTok access tokens live ~24 h,
// so a 20-hour cadence is a FOUR-hour skew: 24h − 4h = due at 20 h of age.
// Setting this to 20h would make tokens due at 4 hours old — six times the
// churn, the exact opposite of the ruling.
const TIKTOK_SKEW_MS = 4 * 60 * 60 * 1000; // due at ~20h of a ~24h token

// ── Dependency injection (testable with a fake store + fake clients) ──────────
function _defaultDeps() {
  return {
    secretStore: require('../store/secret-store'),
    youtubeClient: require('../youtube/analytics-client'),
    // TikTok client is built in WU-B3; resolve lazily and tolerate its absence
    // so this backstop ships before B3 lands. Absent client → tiktok walk is a
    // graceful no-op (logged as 'skipped_no_client').
    tiktokClient: _tryRequire('../tiktok/client'),
    logger: _safeLogger(),
    now: Date.now,
  };
}

function _tryRequire(p) {
  try {
    return require(p);
  } catch (_) {
    return null;
  }
}

// A logger that routes through electron-log (scrubbed by the bootstrap redactor)
// when available, else console. Only ever receives non-secret structured fields.
function _safeLogger() {
  try {
    const log = require('electron-log');
    return {
      info: (...a) => log.info(...a),
      warn: (...a) => log.warn(...a),
      error: (...a) => log.error(...a),
    };
  } catch (_) {
    return {
      info: () => {},
      warn: () => {},
      error: () => {},
    };
  }
}

function _resolveDeps(deps) {
  const d = _defaultDeps();
  return {
    secretStore: (deps && deps.secretStore) || d.secretStore,
    youtubeClient: (deps && deps.youtubeClient) || d.youtubeClient,
    tiktokClient: (deps && deps.tiktokClient !== undefined) ? deps.tiktokClient : d.tiktokClient,
    logger: (deps && deps.logger) || d.logger,
    now: (deps && typeof deps.now === 'function') ? deps.now : d.now,
    staleAfterDays:
      deps && typeof deps.staleAfterDays === 'number' ? deps.staleAfterDays : DEFAULT_STALE_AFTER_DAYS,
    skewMs: deps && typeof deps.skewMs === 'number' ? deps.skewMs : DEFAULT_SKEW_MS,
    // Per-provider override. Falls back to the TikTok constant, NOT to skewMs —
    // a caller tuning the shared default must not silently retune TikTok too.
    tiktokSkewMs:
      deps && typeof deps.tiktokSkewMs === 'number' ? deps.tiktokSkewMs : TIKTOK_SKEW_MS,
  };
}

/**
 * Read an entry's access-token expiry regardless of which field name the
 * provider's write path used.
 *
 * This is a real defect fix, not defensive coding: this job read `expiresAt`,
 * but the TikTok write paths (electron/tiktok/oauth.js, electron/tiktok/client.js)
 * only ever store `accessExpiresAt`. So for every TikTok connection the read was
 * undefined, `_isDue` took its missing-expiry branch, and the entry counted as
 * due on every single tick — the staleness scheduling was inert.
 *
 * `accessExpiresAt` is the canonical name; `expiresAt` is read for any provider
 * still writing the older one. Read both, write only the canonical one.
 */
function _accessExpiresAt(entry) {
  if (!entry || typeof entry !== 'object') return 0;
  if (typeof entry.accessExpiresAt === 'number') return entry.accessExpiresAt;
  if (typeof entry.expiresAt === 'number') return entry.expiresAt;
  return 0;
}

/**
 * Does this token entry need a warm-up refresh now? True when its access token
 * is within the skew window of expiry, OR it has not been refreshed in
 * staleAfterDays. A missing expiry / lastRefreshedAt is treated as "due".
 */
function _isDue(entry, nowMs, skewMs, staleAfterDays) {
  if (!entry || typeof entry !== 'object') return false;
  const expiresAt = _accessExpiresAt(entry);
  if (!expiresAt || expiresAt - skewMs <= nowMs) return true;
  const lastRefreshedAt =
    typeof entry.lastRefreshedAt === 'number' ? entry.lastRefreshedAt : 0;
  if (!lastRefreshedAt) return true;
  const ageMs = nowMs - lastRefreshedAt;
  return ageMs >= staleAfterDays * 24 * 60 * 60 * 1000;
}

// Sentinel codes this module emits ITSELF when the platform client is absent
// (never produced by a provider). A missing client is a benign skip: nothing was
// attempted, so nothing failed. Matched exactly, not by pattern — the whole
// point is that this outcome is reachable only from the two literals below.
const NO_CLIENT_CODES = new Set(['tt_no_client', 'yt_no_client']);

/**
 * Classify a client refresh result into a typed, NON-SECRET outcome string.
 *   - { accessToken } / { ok }       → 'refreshed'
 *   - our own no-client sentinel     → 'skipped_no_client'
 *   - reauth-required typed code     → 'revoked'
 *   - transient typed code           → 'transient'
 *   - anything else                  → 'error'
 *
 * The revocation pattern matches `auth_required`, NOT `reauth_required`: the
 * TikTok client's authoritative revocation code is `tt_auth_required`
 * (electron/tiktok/client.js:173/:210/:216/:238/:307/:377) and the narrower
 * pattern missed every one of them, so a revoked TikTok token classified as
 * 'error'. `auth_required` is a substring of `reauth_required`, so the Google
 * codes (`yt_reauth_required`) keep matching exactly as before.
 */
function _classifyOutcome(res) {
  if (res && (res.accessToken || res.ok === true) && !res.error) return 'refreshed';
  const code = res && typeof res.error === 'string' ? res.error : '';
  if (NO_CLIENT_CODES.has(code)) return 'skipped_no_client';
  if (/auth_required|invalid_grant|invalid_token|revoked/i.test(code)) return 'revoked';
  if (/temporarily_unavailable|timeout|network|rate|429|throttl/i.test(code)) return 'transient';
  return 'error';
}

/**
 * Walk one channel/account through its client refresh, wrapped so a throw is
 * caught, scrubbed-logged, and converted to an 'error' outcome. NEVER logs the
 * token. Returns a { platform, key, outcome } record.
 */
async function _refreshOne(platform, key, refreshFn, logger) {
  try {
    const res = await refreshFn();
    const outcome = _classifyOutcome(res);
    return { platform, key, outcome };
  } catch (e) {
    // The redactor scrubs any secret that might ride in the message; we also keep
    // the logged shape minimal and token-free.
    try {
      logger.error('[refresh-job] token refresh threw', { platform, key, outcome: 'threw' });
    } catch (_) { /* logging must never break the walk */ }
    return { platform, key, outcome: 'threw' };
  }
}

/**
 * Run the backstop walk ONCE. Never throws. Returns a structured summary the
 * caller can log / reschedule on. Each per-token refresh is independently
 * wrapped so one failure never aborts the rest of the walk.
 *
 * @param {object} [deps]
 * @returns {Promise<{ walked:number, refreshed:number, transient:number, revoked:number,
 *                     errored:number, records: Array<{platform,key,outcome}> }>}
 */
async function runOnce(deps) {
  const {
    secretStore, youtubeClient, tiktokClient, logger, now, skewMs, tiktokSkewMs, staleAfterDays,
  } = _resolveDeps(deps);
  const nowMs = now();
  const records = [];

  // ── Google / YouTube channels ───────────────────────────────────────────────
  try {
    const googleNs = (secretStore.getNamespace && secretStore.getNamespace('google')) || {};
    const channels = googleNs.channels && typeof googleNs.channels === 'object' ? googleNs.channels : {};
    for (const channelId of Object.keys(channels)) {
      const entry = channels[channelId];
      if (!entry || !entry.refreshToken) continue;
      if (!_isDue(entry, nowMs, skewMs, staleAfterDays)) continue;
      const rec = await _refreshOne('google', channelId, async () => {
        if (youtubeClient && typeof youtubeClient.getAccessToken === 'function') {
          // Force a refresh by going through the lazy path; if the cached/stored
          // token is still fresh the client returns it without a network call —
          // harmless. _isDue already filtered to the genuinely-due ones.
          return youtubeClient.getAccessToken(channelId, deps);
        }
        return { error: 'yt_no_client' };
      }, logger);
      records.push(rec);
    }
  } catch (e) {
    // A failure ENUMERATING the namespace must not abort the TikTok walk.
    try { logger.error('[refresh-job] google walk failed', { outcome: 'walk_error' }); } catch (_) {}
  }

  // ── TikTok open_ids ──────────────────────────────────────────────────────────
  try {
    const ttNs = (secretStore.getNamespace && secretStore.getNamespace('tiktok')) || {};
    for (const openId of Object.keys(ttNs)) {
      if (openId === 'client') continue;
      const entry = ttNs[openId];
      if (!entry || !entry.refreshToken) continue;
      // TikTok gets its own skew (see TIKTOK_SKEW_MS). The shared default stays
      // untouched for every other provider.
      if (!_isDue(entry, nowMs, tiktokSkewMs, staleAfterDays)) continue;
      const rec = await _refreshOne('tiktok', openId, async () => {
        if (tiktokClient && typeof tiktokClient.getAccessToken === 'function') {
          // Tell the client what "fresh enough" means for THIS caller. Without
          // it the scheduler's verdict is inert: getAccessToken short-circuits
          // on its own 60s skew, so a token with 4h left is returned unchanged
          // and the renewal never happens at 20h. Passing the same skew the
          // scheduler used makes the two layers agree.
          return tiktokClient.getAccessToken(openId, { ...deps, minRemainingMs: tiktokSkewMs });
        }
        if (tiktokClient && typeof tiktokClient.refreshToken === 'function') {
          return tiktokClient.refreshToken(openId, deps);
        }
        return { error: 'tt_no_client', skipped: true };
      }, logger);
      // A missing TikTok client (B3 not yet landed) is a benign skip, not an
      // error — but that is now decided by the SENTINEL CODE in _classifyOutcome,
      // not by rewriting every 'error' here. The old blanket rewrite relabelled
      // any unclassified TikTok failure as "no client installed", so a genuinely
      // revoked token (`tt_auth_required`, which the classifier also used to
      // miss) was reported as a benign skip and the user was never asked to
      // reconnect. The record is pushed exactly as classified.
      records.push(rec);
    }
  } catch (e) {
    try { logger.error('[refresh-job] tiktok walk failed', { outcome: 'walk_error' }); } catch (_) {}
  }

  const summary = {
    walked: records.length,
    refreshed: records.filter((r) => r.outcome === 'refreshed').length,
    transient: records.filter((r) => r.outcome === 'transient').length,
    revoked: records.filter((r) => r.outcome === 'revoked').length,
    errored: records.filter((r) => r.outcome === 'threw' || r.outcome === 'error').length,
    records,
  };
  try {
    logger.info('[refresh-job] keep-warm pass complete', {
      walked: summary.walked,
      refreshed: summary.refreshed,
      transient: summary.transient,
      revoked: summary.revoked,
      errored: summary.errored,
    });
  } catch (_) { /* logging must never break */ }
  return summary;
}

/**
 * Safe wrapper used by main.js's daily timer — guarantees the timer callback
 * never throws (the job reschedules regardless of outcome). Returns the summary
 * or, on the unthinkable, a typed error summary.
 * @param {object} [deps]
 * @returns {Promise<object>}
 */
async function runOnceSafe(deps) {
  try {
    return await runOnce(deps);
  } catch (e) {
    // runOnce already guards every step; this is the final belt-and-braces.
    return { walked: 0, refreshed: 0, transient: 0, revoked: 0, errored: 1, records: [], fatal: true };
  }
}

module.exports = {
  DEFAULT_STALE_AFTER_DAYS,
  DEFAULT_SKEW_MS,
  TIKTOK_SKEW_MS,
  runOnce,
  runOnceSafe,
  // exported for unit assertions
  _isDue,
  _classifyOutcome,
  _refreshOne,
};
