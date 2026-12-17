'use strict';

// electron/shared/sweep-plan.js — the scheduled sweep's bookkeeping rules
// (1.8.4, owner ruling 2026-11-20: collector mode). PURE: no Electron, no
// filesystem, no clock of its own. electron/main.js runSchedulerCheck and
// requestSweepNow apply these to scheduler-state.json.
//
// WHAT IT DECIDES
//   1. Once per period per artist. A "period" runs from one COMPLETED sweep to
//      the next: its key is the scheduler's `lastRunDate` (set, and the target
//      advanced, only when a sweep completes). The key deliberately is not the
//      target time, which the clock-jump and cadence heals may recompute while
//      a retry is owed. Artists already collected for the period are skipped by
//      a retry or a catch-up, so neither sweeps an artist twice.
//   2. Network-down is not a finished sweep. An artist whose every attempted
//      platform failed because the network was down (or the Mac went offline
//      while it ran) collected nothing; it is left NOT done for the period and
//      the sweep is recorded as failed with `network: true`. Every other
//      outcome — success, partial success, a platform error such as an expired
//      sign-in — counts as the period's run for that artist: retrying those
//      would raise the frequency, and their cause is shown on Status instead.
//   3. When a failed sweep may retry. A network failure retries as soon as the
//      Mac is back online (main skips while offline; the 60-second tick picks
//      it up), with a small floor so a flapping link cannot loop. Any other
//      failure keeps the existing 30-minute backoff.
//   4. "Run sweep now" floor. A manual sweep is refused within
//      RUN_NOW_MIN_INTERVAL_MS of the last sweep's start. This only ever
//      REDUCES runs (the dashboard refresh it replaces had no floor at all).
//   5. AT MOST ONE SUCCESSFUL SWEEP per included artist (per platform) per
//      SCHEDULE PERIOD (coordinator ruling 2026-11-20). The schedule period is
//      the span from the latest scheduled occurrence at or before now to the
//      next (periodStartMs; a calendar day for the manual cadence). Every
//      platform that collects successfully is recorded with its time
//      (state.platformOk). A platform already successful this period is never
//      swept again in it — by a retry, a catch-up or "Run sweep now" — and
//      "Run sweep now" is offered only while something is still owed
//      (owedPlan): an artist not yet swept, or one whose sweep failed for any
//      reason (an expired sign-in included), so a reconnect can be followed by
//      a re-run of just that artist without waiting for the next period.
//
// Nothing here can add a platform, deepen a sweep, or schedule more often than
// the user's own schedule settings; it only decides which already-scheduled
// work is still owed.

const { classifyError } = require('./error-codes');
// Pure apart from one read-only import of tos-guard's DROPPED_PLATFORMS set.

/** The existing retry backoff for a non-network failure (unchanged). */
const RETRY_BACKOFF_MS = 30 * 60 * 1000;
/** Floor between network-failure retries once the Mac is online again. */
const NETWORK_RETRY_MIN_MS = 10 * 60 * 1000;
/** "Run sweep now" is refused this soon after the last sweep started. */
const RUN_NOW_MIN_INTERVAL_MS = 60 * 60 * 1000;

const NETWORK_CODES = new Set(['E_CONNECTOR_NETWORK']);

/** Is an error message a network-layer failure (DNS, connection refused/reset, net::ERR_*)? */
function isNetworkMessage(msg) {
  if (typeof msg !== 'string' || !msg) return false;
  try { return NETWORK_CODES.has(classifyError(msg)); } catch (_) { return false; }
}

/** The period key a sweep runs against: 'since:<lastRunDate>' ('since:never' before the first). */
function periodKeyOf(state) {
  const d = state && typeof state.lastRunDate === 'string' && state.lastRunDate ? state.lastRunDate : 'never';
  return `since:${d}`;
}

/** The account ids already collected for `key` (a fresh period has none). */
function doneForPeriod(state, key) {
  const p = state && state.period && typeof state.period === 'object' ? state.period : null;
  if (!p || p.key !== key || !Array.isArray(p.done)) return [];
  return p.done.filter((id) => typeof id === 'string' && id);
}

/** A copy of `state` with `accountId` marked done for `key`. */
function withArtistDone(state, key, accountId) {
  const done = doneForPeriod(state, key);
  if (typeof accountId === 'string' && accountId && !done.includes(accountId)) done.push(accountId);
  return { ...(state || {}), period: { key, done } };
}

/**
 * One artist's outcome from the runner's summary entry ({ results, errors,
 * skipped? }). → 'skipped' | 'done' | 'network'
 *   online  false when the Mac was offline as the artist finished
 */
function artistOutcome(entry, { online = true } = {}) {
  if (!entry || typeof entry !== 'object' || entry.skipped) return 'skipped';
  const errs = Object.values(entry.errors && typeof entry.errors === 'object' ? entry.errors : {});
  const okCount = Object.keys(entry.results && typeof entry.results === 'object' ? entry.results : {}).length;
  if (errs.length === 0) return 'done';
  if (okCount > 0) return 'done';
  if (online === false) return 'network';
  return errs.every((m) => isNetworkMessage(String(m))) ? 'network' : 'done';
}

/**
 * The whole sweep's verdict. → { networkFailed: [accountId], done: [accountId] }
 */
function sweepVerdict(summary, { online = true } = {}) {
  const out = { networkFailed: [], done: [] };
  if (!summary || typeof summary !== 'object') return out;
  for (const [id, entry] of Object.entries(summary)) {
    const o = artistOutcome(entry, { online });
    if (o === 'network') out.networkFailed.push(id);
    else if (o === 'done') out.done.push(id);
  }
  return out;
}

/**
 * May a failed sweep from today retry now?
 *   last  scheduler-state lastAutoScrape ({ date, status, failedAtMs, network })
 */
function failedRetryDue(last, { todayStr, nowMs }) {
  if (!last || last.date !== todayStr || last.status !== 'failed') return false;
  const backoff = last.network === true ? NETWORK_RETRY_MIN_MS : RETRY_BACKOFF_MS;
  return (nowMs - (Number(last.failedAtMs) || 0)) >= backoff;
}

/**
 * Is an artist in the scheduled sweep? The one rule (scraper-runner's
 * getAutoScrapeConfig and Status both read it): settings.autoScrapePerArtist
 * wins when it names the artist, then the account's own autoScrape.enabled,
 * else included.
 */
function artistIncluded(account, settings) {
  const id = account && account.id;
  const perArtist = settings && settings.autoScrapePerArtist && typeof settings.autoScrapePerArtist === 'object'
    ? settings.autoScrapePerArtist : null;
  if (perArtist && typeof id === 'string' && Object.prototype.hasOwnProperty.call(perArtist, id)) return !!perArtist[id];
  if (account && account.autoScrape && typeof account.autoScrape === 'object' && 'enabled' in account.autoScrape) {
    return !!account.autoScrape.enabled;
  }
  return true;
}

/** electron/tos-guard.js DROPPED_PLATFORMS (read only; empty if unreadable). */
function _droppedPlatforms() {
  try {
    const d = require('../tos-guard').DROPPED_PLATFORMS;
    return d && typeof d.has === 'function' ? d : new Set();
  } catch (_) {
    return new Set();
  }
}

/**
 * The platforms of an account the sweep would run: enabled, with at least one
 * non-empty string field (username / pageId / url). The runner's own filter.
 * 1.8.4 fix: a permanently dropped platform (tos-guard DROPPED_PLATFORMS, e.g.
 * twitter) can never succeed, so it is never "owed": otherwise its artist
 * stayed owed forever and Status kept offering Run sweep now.
 */
function eligiblePlatforms(account) {
  const ps = account && account.platforms && typeof account.platforms === 'object' ? account.platforms : {};
  const dropped = _droppedPlatforms();
  return Object.keys(ps).filter((k) => {
    const pc = ps[k];
    if (!pc || !pc.enabled) return false;
    if (dropped.has(String(k).toLowerCase().replace(/_\d+$/, ''))) return false;
    return Object.entries(pc).some(([f, v]) => f !== 'enabled' && typeof v === 'string' && v.trim());
  });
}

/**
 * The start of the schedule period that contains `nowMs`: the latest scheduled
 * occurrence at or before now. `computeNext(date, cadence, hour, dayOfWeek, tz)`
 * is electron/shared/scheduler.js computeNextScheduledAtMsForCadence (strictly
 * after `date`). The manual cadence has no grid: the period is the local day.
 */
function periodStartMs({ nowMs, cadence, hour, dayOfWeek, tz, computeNext }) {
  if (cadence === 'manual' || typeof computeNext !== 'function') {
    const d = new Date(nowMs);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }
  const span = cadence === 'daily' ? 3 * 86400000 : 9 * 86400000;
  let c = computeNext(new Date(nowMs - span), cadence, hour, dayOfWeek, tz);
  if (!Number.isFinite(c) || c > nowMs) {
    const d = new Date(nowMs);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }
  for (let i = 0; i < 16; i++) {
    const n = computeNext(new Date(c), cadence, hour, dayOfWeek, tz);
    if (!Number.isFinite(n) || n > nowMs || n <= c) break;
    c = n;
  }
  return c;
}

const PLATFORM_OK_KEEP_MS = 21 * 86400000;
const _okKey = (accountId, platform) => `${accountId}|${platform}`;

/**
 * Success times dated after `nowMs` (the clock was wrong when they were
 * recorded, or has since been set back) are read as `nowMs`. Dropping them
 * re-swept a platform that had just succeeded; keeping them as-is read
 * "already swept" for weeks. Clamped, the entry still counts for the period
 * the clock now shows, and ages out like any other at the next period
 * (main.js persists the clamp, so it does not slide forward with the clock).
 * → { platformOk, changed }
 */
function clampFutureOk(platformOk, nowMs) {
  const raw = platformOk && typeof platformOk === 'object' ? platformOk : {};
  const out = {};
  let changed = false;
  for (const [k, v] of Object.entries(raw)) {
    if (Number.isFinite(nowMs) && Number.isFinite(v) && v > nowMs) { out[k] = nowMs; changed = true; } else out[k] = v;
  }
  return { platformOk: out, changed };
}

/**
 * The per-key latest success from scheduler-state.json (`stateOk`) and the run
 * ledger (`ledgerOk`), clamped to `nowMs`. The ledger fills what the state file
 * lost (deleted, damaged, an older copy restored, a crash before an artist's
 * bookkeeping). A ledger time dated after now is used only for a key the state
 * file has no entry for (pinned to now, so nothing is swept twice): where the
 * state has its own entry — which the scheduler pins to now once when the clock
 * goes back — that entry wins, so a future-dated ledger row cannot read
 * "already swept" until its date passes. Subtracts only.
 */
function mergeOk(stateOk, ledgerOk, nowMs) {
  const st = stateOk && typeof stateOk === 'object' ? stateOk : {};
  const lg = ledgerOk && typeof ledgerOk === 'object' ? ledgerOk : {};
  const out = {};
  for (const [k, v] of Object.entries(st)) if (Number.isFinite(v)) out[k] = v;
  for (const [k, v] of Object.entries(lg)) {
    if (!Number.isFinite(v)) continue;
    const have = Number.isFinite(out[k]);
    if (Number.isFinite(nowMs) && v > nowMs && have) continue;
    if (!have || v > out[k]) out[k] = v;
  }
  return clampFutureOk(out, nowMs).platformOk;
}

/** A copy of `state` with `platforms` of `accountId` recorded successful at `atMs` (old entries pruned). */
function withPlatformsOk(state, accountId, platforms, atMs) {
  const prev = clampFutureOk(state && state.platformOk, atMs).platformOk;
  const next = {};
  for (const [k, v] of Object.entries(prev)) {
    if (Number.isFinite(v) && atMs - v < PLATFORM_OK_KEEP_MS) next[k] = v;
  }
  if (typeof accountId === 'string' && accountId) {
    for (const p of Array.isArray(platforms) ? platforms : []) {
      if (typeof p === 'string' && p) next[_okKey(accountId, p)] = atMs;
    }
  }
  return { ...(state || {}), platformOk: next };
}

/**
 * What is still owed this period.
 *   accounts   accounts.json accounts
 *   settings   settings (autoScrapePerArtist)
 *   platformOk state.platformOk
 *   sinceMs    periodStartMs
 *   nowMs      optional; entries dated more than a day after it are ignored
 * → { included, owed:[{ id, name, platforms }], skipAccountIds, skipPlatforms:{ id:[ok platforms] }, nothingOwed }
 */
function owedPlan({ accounts, settings, platformOk, sinceMs, nowMs = null }) {
  const ok = clampFutureOk(platformOk, nowMs).platformOk;
  const out = { included: 0, owed: [], skipAccountIds: [], skipPlatforms: {}, nothingOwed: true };
  for (const a of Array.isArray(accounts) ? accounts : []) {
    if (!a || typeof a.id !== 'string' || !artistIncluded(a, settings)) continue;
    out.included += 1;
    const plats = eligiblePlatforms(a);
    const done = plats.filter((p) => Number.isFinite(ok[_okKey(a.id, p)]) && ok[_okKey(a.id, p)] >= sinceMs);
    const owed = plats.filter((p) => !done.includes(p));
    if (owed.length === 0) { out.skipAccountIds.push(a.id); continue; }
    if (done.length) out.skipPlatforms[a.id] = done;
    out.owed.push({ id: a.id, name: typeof a.name === 'string' && a.name.trim() ? a.name.trim() : 'Unnamed artist', platforms: owed });
    out.nothingOwed = false;
  }
  return out;
}

/**
 * Is "Run sweep now" allowed? → { ok:true } | { ok:false, code, retryAt }
 *   lastStartMs  when the last sweep (scheduled or manual) started
 */
function runNowAllowed({ lastStartMs = null, nowMs }) {
  const last = Number(lastStartMs);
  if (Number.isFinite(last) && last > 0 && nowMs - last < RUN_NOW_MIN_INTERVAL_MS && nowMs >= last) {
    return { ok: false, code: 'E_SWEEP_TOO_SOON', retryAt: last + RUN_NOW_MIN_INTERVAL_MS };
  }
  return { ok: true };
}

module.exports = {
  RETRY_BACKOFF_MS,
  NETWORK_RETRY_MIN_MS,
  RUN_NOW_MIN_INTERVAL_MS,
  isNetworkMessage,
  periodKeyOf,
  doneForPeriod,
  withArtistDone,
  artistOutcome,
  sweepVerdict,
  failedRetryDue,
  runNowAllowed,
  artistIncluded,
  eligiblePlatforms,
  periodStartMs,
  withPlatformsOk,
  clampFutureOk,
  mergeOk,
  owedPlan,
};
