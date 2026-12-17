// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

const path = require('path');
const { app } = require('electron');
const log = require('electron-log');
const { v4: uuidv4 } = require('uuid');
const store = require('./store');
const { runDriftCanary } = require('./scraper-drift-canary');
const usageTracker = require('./usage-tracker');
const normalizeResult = require('../src/utils/normalize');
const { ALLOWED_PLATFORMS, getBasePlatform, sortPlatformsForExecution } = require('../src/shared/platforms');
const { BROWSER_SESSION_BASES } = require('./shared/platform-constants');
const scrapeGate = require('./scrape-gate');
const tosGuard = require('./tos-guard');
// 154-1: the desktop app does not collect. See electron/collection-switch.js.
const collectionSwitch = require('./collection-switch');

const defaultConfig = require('../config/targets');
const { mirrorInsertRun, mirrorFinishRun, mirrorInsertRawResult, RUN_TYPE, STATUS } = require('./v2/ingest/scrape-runs-mirror');
const { finishRun: _dbFinishRun } = require('./v2/write-models/scrape-runs');
const { ingestYoutubeMusicDiscography } = require('./v2/ingest/youtubemusic-discography');
const { ingestSoundcloudDiscography } = require('./v2/ingest/soundcloud-discography');
const { ingestInstagramDemographics } = require('./v2/ingest/instagram-demographics');
// P1a — the scrape→observations projection. Hooked AFTER the identity
// write-back block (see the call site) so `deriveIdentity` sees the identity
// this run just wrote.
const { projectScrapeObservations } = require('./v2/ingest/scrape-observations');
// PHASE 2 — the post-metrics→observations projection. Hooked AFTER the P1a
// block (same reason: `deriveIdentity` must see this run's identity write-back)
// and BEFORE the U4 findings block.
const { projectPostMetricObservations } = require('./v2/ingest/post-metric-observations');
const { projectCommentObservations } = require('./v2/ingest/comment-observations');
// U4 — the post-scrape findings evaluation. Hooked AFTER the P1a projection
// block (see the call site) so it evaluates over evidence that includes this
// run. Runs on EVERY device: findings are local recomputation over shared
// evidence, not evidence, so they are NOT writer-gated.
const { runFindingsEvaluation } = require('./v2/findings/runner');
const { recordConnectionCapture } = require('./v2/write-models/connection-freshness');
// U3c / OG-6. The identity write-back planner (pure) plus the derivation helper
// that makes the pre-existing username backfill identity-aware. Neither one
// derives identity a second time: `deriveExternalKeyFromValue` and
// `planIdentityWriteBack` both route through the single `deriveIdentity` in
// src/shared/identity-census.js, which is also what the pull-side resolver
// re-runs — so the forward and inverse answers cannot drift apart.
const {
  planIdentityWriteBack,
  applyIdentityWriteBack,
  recordIdentityRefusal,
  ACTION: IDENTITY_ACTION,
} = require('./v2/write-models/identity-writeback');
const { deriveExternalKeyFromValue } = require('../src/shared/identity-census');
// CHANNELS is no longer needed here: the only consumer was the local
// _broadcastActivityUpdate body, which now lives in shared/activity-broadcast.js
// and requires ipc-contract itself.

const FRESHNESS_SOCIAL_BASES = new Set(['instagram', 'tiktok', 'facebook', 'youtube', 'twitter', 'x', 'bluesky']);

// U3c / OG-6. A typed identity refusal is EVIDENCE FOR THE OWNER, not a log
// line that scrolls away. The PERSISTENCE lives in the write model
// (`recordIdentityRefusal`), where writes belong and where the HLTH1-DUP
// hardening guard — which forbids THIS file from writing health_events, so a
// scrape failure is never mirrored into both the timeline and the health table
// — is left byte-for-byte alone. This wrapper only routes and logs.
//
// NOTE ON SCOPE: nothing in this unit reads or writes connection-freshness, and
// `_recordSocialFreshness` above is untouched — S2-SEAM-OQ3 stays quarantined
// and demonstrably unmodified.
function _surfaceIdentityRefusal(accountId, platformKey, decision) {
  try {
    recordIdentityRefusal({ accountId, platformKey, decision });
  } catch (e) {
    log.warn(`[scraper-runner] identity refusal could not be recorded: ${e && e.message}`);
  }
  log.warn(`[scraper-runner] identity write-back REFUSED for ${platformKey} on ${accountId}: ${decision.code} — ${decision.message}`);
}

function _socialFreshnessRowCount(normalizedResult) {
  if (!normalizedResult || typeof normalizedResult !== 'object') return 0;
  if (Array.isArray(normalizedResult.recent_posts)) return normalizedResult.recent_posts.length;
  return 0;
}

function _recordSocialFreshness({ accountId, platform, basePlatform, normalizedResult, runId }) {
  if (!FRESHNESS_SOCIAL_BASES.has(basePlatform)) return;
  const rowCount = _socialFreshnessRowCount(normalizedResult);
  // A followers/demographics-only refresh (0 posts) is still a successful
  // capture — only the post count is 0. Treat a positive followers reading as
  // an 'ok' outcome so it is not mislabeled 'empty'. rowCount stays the post
  // count (do NOT skew it with the followers number).
  const followersRefreshed =
    Number.isFinite(Number(normalizedResult && normalizedResult.followers)) &&
    Number(normalizedResult.followers) > 0;
  recordConnectionCapture({
    accountId,
    platformKey: platform,
    basePlatform,
    sourceTier: 'social',
    sourceOrigin: 'scrape',
    captureOutcome: (rowCount > 0 || followersRefreshed) ? 'ok' : 'empty',
    rowCount,
    runId,
  });
}

// Broadcast an activity-surface ping to every open window. The body used to be
// duplicated verbatim in comments-runner; it now lives in exactly one place
// (electron/shared/activity-broadcast.js). Bound to the same local name so all
// eighteen call sites (15 here, 3 in comments-runner) are unchanged.
const { broadcastActivityUpdate: _broadcastActivityUpdate } = require('./shared/activity-broadcast');

// --- Injected event sink (U5 — runner decoupling) ----------------------------
//
// The runners used to take a positional `mainWindow` (an Electron
// BrowserWindow) and call `mainWindow.webContents.send(channel, payload)`
// inline. That welded desktop-collector orchestration to the window/IPC layer:
// the runners could not be driven by anything that is not a BrowserWindow, and
// the trailer seam could not be lifted out of Electron.
//
// They now take an injected sink instead:
//
//     emit(channel: string, payload: object) => void
//
// Call sites build the sink from a window with `makeWindowEmitter(win)`. The
// channel names and payload shapes are UNCHANGED, so renderer-observable
// behaviour is byte-identical to the positional-window version.
const NOOP_EMIT = () => {};

// Build an emit sink backed by a BrowserWindow. Returns null when there is no
// window at all (the runners normalize null to a no-op, which is exactly the
// old "no mainWindow" behaviour).
//
// The absent/destroyed guard is re-evaluated on EVERY send — which is where
// the old inline `if (mainWindow && !mainWindow.isDestroyed())` check lived at
// the THREE single-send sites (scraper-runner's own sendProgress and the two
// per-platform error sends). Do NOT hoist the check to construction time: that
// would regress the destroyed-mid-run case.
//
// The fourth site was different, and per-send re-evaluation is WRONG for it.
// `comments-runner`'s sendProgress emitted an ordered PAIR (COMMENTS.PROGRESS
// then scrape:progress) behind ONE guard evaluation, so the renderer either got
// both halves of a progress event or neither. Re-checking between them lets a
// window destroyed mid-pair deliver the legacy channel and drop the unified
// one — a torn event, and a renderer-observable change.
//
// `emit.snapshot()` is how a pair-atomic call site opts back into the old
// semantics: it evaluates the guard ONCE and returns a sink whose decision is
// frozen for the rest of that logical event. Callers that send a single event
// keep using `emit` directly.
function makeWindowEmitter(win) {
  if (!win) return null;
  const emit = (channel, payload) => {
    if (!win) return;
    if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return;
    win.webContents.send(channel, payload);
  };
  // Freeze the send/no-send decision for one logical (possibly multi-channel)
  // event. Mirrors fc28863e comments-runner.js:124-125 exactly:
  //   const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  //   if (!win) return;
  // …after which both sends went to the captured window unconditionally.
  emit.snapshot = () => {
    if (!win) return NOOP_EMIT;
    if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return NOOP_EMIT;
    return (channel, payload) => { win.webContents.send(channel, payload); };
  };
  return emit;
}

// Normalize an injected sink.
//   null / undefined -> no-op sink (the old "no window" case)
//   function         -> used as-is
//   anything else    -> hard TypeError
//
// The throw is deliberate. The one failure this refactor must never introduce
// is SILENT event loss: an unconverted call site still passing a BrowserWindow
// positionally would otherwise degrade to a no-op and the renderer would just
// stop receiving progress, with nothing in the logs. Fail loudly instead.
function _normalizeEmit(emit, where) {
  if (emit == null) return NOOP_EMIT;
  if (typeof emit === 'function') return emit;
  const err = new TypeError(
    `[scraper-runner] ${where}: expected emit(channel, payload) or null, received ` +
    `${Object.prototype.toString.call(emit)} — build the sink with makeWindowEmitter(win)`
  );
  err.code = 'E_RUNNER_SINK';
  throw err;
}

// --- Cancellation registry ---
// Two-level: run-level (stops outer loops) + scrape-level (closes browser context)
const _activeRuns = new Map();  // runId -> { cancelled: boolean, ac: AbortController, accountId: string|null }
const _activeScrapes = new Map(); // scrapeId -> { ac: AbortController, accountId: string, runId: string, platform: string }

// --- Per-platform cancel intent ---
// A single-platform cancel (scrape:cancel-platform) may fire while that platform
// is executing INSIDE a bulk run (runAllScrapers / runAllAccounts /
// runScheduledScrapes). We must abort only that platform's scrape and let the
// bulk run's OTHER platforms finish. But aborting the platform's controller
// makes its scrape throw CANCELLED up into the bulk run's `runOne`, which would
// otherwise record it as a platform ERROR (poisoning hadErrors / the run's
// final status). This set lets `runOne` tell a DELIBERATE per-platform cancel
// apart from a genuine scrape error and skip it cleanly — WITHOUT marking the
// run cancelled or failed. Keyed accountId+platformKey (NUL-separated). Added
// only when an in-flight scrape was actually aborted, then consumed exactly once
// (by the bulk runOne, or cleared by the standalone path's finally).
const _cancelledPlatformKeys = new Set();
function _platformCancelKey(accountId, platform) { return `${accountId}\u0000${platform}`; }

// --- Per-launch coalescing guard (accountId:platformKey:maxPosts -> record) ---
// Keyed on the concrete platform_key (not base) so `instagram` and
// `instagram_2` are distinct work items. The effective maxPosts depth is part
// of the key: a 5-post request and a 20-post request are deliberately distinct
// collection requests, while equivalent requests share one launch record.
//
// This map is the in-process mutex for a concrete scrape launch. It is
// published before runScraper returns to its caller, remains held until the
// underlying work settles, and is released from the shared promise's terminal
// handler for success, error, cancellation, and scrape-gate quit-drain aborts.
// A second invocation for the same key attaches to the live record instead of
// launching a second collection/save path with a fresh captured_at.
//
// DEFECT 1 fix: previously a plain Promise was stored here and returned
// verbatim to coalescing callers, silently ignoring each caller's own signal.
// Now we store a record { promise, scrapeAc, sharerSignals } where:
//   - promise      the underlying shared scrape promise (first caller's path)
//   - scrapeAc     the AbortController that drives combinedSignal inside
//                  _runScraperInternal; aborted only when ALL sharer signals
//                  have aborted (or when H1 cancelScrapesForAccount fires)
//   - sharerSignals Set of AbortSignal objects for each caller that provided one
//
// A coalescing caller gets Promise.race([promise, <per-caller reject-on-abort>]),
// so its own abort rejects only its view of the scrape. The shared scrape
// (and the first caller) continues unless ALL sharer signals have aborted.
const _inFlightScrapes = new Map();

function _scrapeLaunchKey(accountId, platform, maxPostsKey) {
  return `${accountId}:${platform}:${maxPostsKey}`;
}

// --- Shared-session serialization (basePlatform -> Promise chain tail) ---
// Instagram, Facebook, and TikTok all drive a single Playwright profile + one
// shared storage.json per base platform. Running two browser-based scrapes of
// the same base in parallel collides on the profile dir (Chromium Singleton
// locks), the shared cookie jar, and on our own storage-write pattern — the
// losing run either crashes, stalls on a lock, or silently overwrites fresh
// cookies with a stale snapshot. Serialize them instead: a new `instagram_2`
// scrape chains after any in-flight `instagram` or `instagram_N` scrape.
//
// Different base platforms (ig vs fb vs tt vs yt vs spotify) remain parallel —
// each owns its own profile dir.
const SHARED_SESSION_BASES = BROWSER_SESSION_BASES; // DEEP-034: single source
const _sharedSessionLocks = new Map();
const BROWSER_BASES = BROWSER_SESSION_BASES; // DEEP-034: single source

// Serialize work that drives a base platform's single shared Playwright
// profile + storage.json. A new entrant chains after any in-flight one on the
// same base; different bases stay parallel. Returns the promise for THIS unit.
// Exported so the POST_INDEX.REFRESH handler can route post-refreshes through
// the SAME per-base lock, preventing a refresh's stale-context close from
// clobbering fresh cookies written by a concurrent scrape.
function withSharedSession(basePlatform, fn) {
  const previous = _sharedSessionLocks.get(basePlatform) || Promise.resolve();
  const p = previous.catch(() => {}).then(() => fn());
  _sharedSessionLocks.set(basePlatform, p);
  const clearLock = () => {
    if (_sharedSessionLocks.get(basePlatform) === p) _sharedSessionLocks.delete(basePlatform);
  };
  p.then(clearLock, clearLock);
  return p;
}
const MAX_CONCURRENT_BROWSER_BASES = 3;

// runId / scrapeId are UUIDs for clearer cross-module traceability.
function _newRunId() { return `run_${uuidv4()}`; }
function _newScrapeId() { return `scrape_${uuidv4()}`; }

// Defensive clamp for maxPosts. A negative or non-finite value upstream causes
// `Array.slice(0, -5)` to silently return a different subset of posts instead
// of the intended head — data corruption disguised as success.
function _clampMaxPosts(raw, fallback) {
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) return Math.min(200, Math.floor(n));
  const fb = Number(fallback);
  if (Number.isFinite(fb) && fb > 0) return Math.min(200, Math.floor(fb));
  return 20;
}

// Build the coalesce key segment for the requested `maxPosts` depth.
//
// Number/string forms of the SAME requested depth collapse (20 and "20" and
// " 50 " used to produce distinct keys and bypass coalescing entirely), and the
// key is clamped exactly like `_clampMaxPosts` so 500 and "500" both land on
// the 200 the scraper actually applies.
//
// SA-009 pin: "no depth requested" canonicalizes to the 'default' SENTINEL, not
// to today's numeric default. The sentinel is deliberately distinct from an
// explicit `maxPosts: 20`: the key names what the CALLER asked for, so it stays
// stable if `defaultConfig.scrape.maxPostsPerPlatform` is ever retuned, and two
// callers only share a live scrape when they asked for the same thing. Absent,
// zero, negative, and non-numeric all reduce to that one sentinel.
const COALESCE_DEFAULT_DEPTH_KEY = 'default';
function _coalesceMaxPostsKey(raw) {
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) return String(Math.min(200, Math.floor(n)));
  return COALESCE_DEFAULT_DEPTH_KEY;
}

async function _runPlatformEntriesConcurrently(platformEntries, runOne, shouldStop) {
  const apiPlatforms = [];
  const browserBaseGroups = new Map();

  for (const entry of platformEntries) {
    const [platform] = entry;
    const base = getBasePlatform(platform);
    if (BROWSER_BASES.has(base)) {
      if (!browserBaseGroups.has(base)) browserBaseGroups.set(base, []);
      browserBaseGroups.get(base).push(entry);
    } else {
      apiPlatforms.push(entry);
    }
  }

  const runBaseGroup = async (entries) => {
    for (const [platform] of entries) {
      if (shouldStop()) return;
      await runOne(platform);
    }
  };

  const baseGroups = Array.from(browserBaseGroups.values());
  let nextGroup = 0;
  const browserWorkers = Array.from(
    { length: Math.min(MAX_CONCURRENT_BROWSER_BASES, baseGroups.length) },
    async () => {
      while (nextGroup < baseGroups.length && !shouldStop()) {
        const group = baseGroups[nextGroup++];
        await runBaseGroup(group);
      }
    }
  );

  await Promise.all([
    Promise.allSettled(apiPlatforms.map(([platform]) => runOne(platform))),
    ...browserWorkers,
  ]);
}

// _sweepRunningRowsToCancel — mark every 'running' scrape_run row that
// matches the cancel scope as 'cancelled' in the DB immediately, without
// waiting for the hung (or orphaned) async work to finish.
//
// This is the crux of the orphaned-run fix: after a renderer reload
// _activeRuns is empty so iterating the in-memory map cancels nothing in
// the store. Any run still flagged 'running' in the DB is either:
//   (a) actively hung (stale session — the scraper's promise never rejects
//       because the underlying browser/network call doesn't respect the
//       AbortSignal), or
//   (b) orphaned — process restarted but reconcileStaleRuns wasn't called yet
//       (should be rare; reconcileStaleRuns fires at boot).
//
// Either way: write the terminal status NOW so the activity read model stops
// reporting them as in-flight on the very next query.
//
// accountId === null  → cancel ALL running rows (cancel-all scope)
// accountId === string → cancel only rows for that account
//
// Returns the count of rows actually updated.
function _sweepRunningRowsToCancel(accountId) {
  try {
    const { getDbSafe } = require('./v2/db/helpers/db-safe');
    const db = getDbSafe();
    if (!db) return 0;
    const ts = new Date().toISOString();
    let result;
    if (accountId == null) {
      result = db.prepare(`
        UPDATE scrape_runs
        SET status = 'cancelled',
            finished_at = COALESCE(finished_at, ?),
            error_message = COALESCE(error_message, 'cancelled by user'),
            error_code = COALESCE(error_code, 'CANCELLED')
        WHERE status = 'running'
      `).run(ts);
    } else {
      result = db.prepare(`
        UPDATE scrape_runs
        SET status = 'cancelled',
            finished_at = COALESCE(finished_at, ?),
            error_message = COALESCE(error_message, 'cancelled by user'),
            error_code = COALESCE(error_code, 'CANCELLED')
        WHERE status = 'running'
          AND account_id = ?
      `).run(ts, accountId);
    }
    return result.changes || 0;
  } catch (err) {
    // Never let a DB sweep failure suppress the in-memory abort.
    log.warn('[scraper-runner] _sweepRunningRowsToCancel failed:', err && err.message);
    return 0;
  }
}

function cancelAllScrapes() {
  // Step 1: abort every known in-memory run and scrape controller so actively
  // running async work can stop as soon as possible.
  for (const run of _activeRuns.values()) {
    run.cancelled = true;
    run.ac.abort();
  }
  for (const scrape of _activeScrapes.values()) {
    scrape.ac.abort();
  }

  // Step 2: definitively mark all still-running DB rows cancelled, including
  // rows for hung or orphaned runs whose in-memory entries no longer exist
  // (e.g. after a renderer reload or a process restart that skipped boot
  // reconciliation). This is what actually clears the "stuck loading" state.
  const swept = _sweepRunningRowsToCancel(null);

  // Step 3: broadcast an activity update so every open window immediately
  // re-fetches activity data and the "loading" rows vanish from the UI.
  if (swept > 0 || _activeRuns.size > 0) {
    _broadcastActivityUpdate('cancel-all', null);
  }

  return swept;
}

function cancelScrapesForAccount(accountId) {
  // Step 1: abort known in-memory entries for this account.
  for (const [, run] of _activeRuns) {
    if (run.accountId === accountId) {
      run.cancelled = true;
      run.ac.abort();
    }
  }
  for (const [, scrape] of _activeScrapes) {
    if (scrape.accountId === accountId) {
      scrape.ac.abort();
    }
  }

  // Step 2: sweep DB rows — catches orphaned / hung runs.
  const swept = _sweepRunningRowsToCancel(accountId);

  // Step 3: broadcast so the UI clears immediately.
  if (swept > 0 || [..._activeRuns.values()].some(r => r.accountId === accountId)) {
    _broadcastActivityUpdate('cancel-account', null);
  }

  return swept;
}

// _sweepRunningPlatformRowsToCancel — platform-scoped sibling of
// _sweepRunningRowsToCancel. Marks only the 'running' scrape_run rows for THIS
// (account_id, platform_key) cancelled. Critically it filters on
// `platform_key = ?`, which never matches the account-wide bulk run row
// (whose platform_key is NULL) — so cancelling one platform of a bulk run
// leaves the run row untouched and the run keeps going. Returns rows updated.
function _sweepRunningPlatformRowsToCancel(accountId, platform) {
  try {
    const { getDbSafe } = require('./v2/db/helpers/db-safe');
    const db = getDbSafe();
    if (!db) return 0;
    const ts = new Date().toISOString();
    const result = db.prepare(`
      UPDATE scrape_runs
      SET status = 'cancelled',
          finished_at = COALESCE(finished_at, ?),
          error_message = COALESCE(error_message, 'cancelled by user'),
          error_code = COALESCE(error_code, 'CANCELLED')
      WHERE status = 'running'
        AND account_id = ?
        AND platform_key = ?
    `).run(ts, accountId, platform);
    return result.changes || 0;
  } catch (err) {
    log.warn('[scraper-runner] _sweepRunningPlatformRowsToCancel failed:', err && err.message);
    return 0;
  }
}

// Cancel ONLY the scrape(s) for a single (accountId, platformKey). This is the
// per-row "Cancel" button path. It deliberately does NOT touch _activeRuns: a
// bulk run covers many platforms and must survive so its other platforms
// finish. We abort just the matching per-platform scrape controllers and sweep
// just that platform's DB rows. When the aborted platform is running inside a
// bulk run, we record the cancel intent in _cancelledPlatformKeys so that run's
// `runOne` skips the platform cleanly (no false error, no run-level cancel).
function cancelScrapesForPlatform(accountId, platform) {
  // Step 1: abort every in-memory scrape controller matching this account +
  // concrete platform key. Different maxPosts values can yield >1 live scrape
  // for the same (account, platform); abort them all.
  let aborted = 0;
  for (const [, scrape] of _activeScrapes) {
    if (scrape.accountId === accountId && scrape.platform === platform) {
      scrape.ac.abort();
      aborted++;
    }
  }

  // Record the deliberate-cancel intent ONLY when we actually aborted a live
  // scrape — this keeps stale keys out of the set for a no-op cancel. The set
  // entry is consumed exactly once downstream (bulk runOne, or the standalone
  // finally). abort() dispatches its listeners synchronously but the scrape's
  // CANCELLED throw surfaces on a later microtask, so setting the key here
  // (still synchronous) is safely ordered before any runOne catch runs.
  if (aborted > 0) {
    _cancelledPlatformKeys.add(_platformCancelKey(accountId, platform));
  }

  // Step 2: sweep DB rows for THIS platform only — catches orphaned / hung
  // per-platform rows and never the account-wide run row (platform_key NULL).
  const swept = _sweepRunningPlatformRowsToCancel(accountId, platform);

  // Step 3: broadcast so the UI clears the cancelled row immediately.
  if (swept > 0 || aborted > 0) {
    _broadcastActivityUpdate('cancel-platform', null);
  }

  return swept;
}

// Build a per-caller cancel promise: resolves to nothing, rejects with
// {code:'CANCELLED'} when `sig` fires. Used so a coalescing caller can bail
// out of its own view of the scrape without aborting the shared underlying work.
//
// Returns { promise, cleanup } where cleanup() removes the abort listener so
// it does not leak on the success path (DEEP-028). The caller MUST call
// cleanup() once the underlying work settles (success or failure).
// For the already-aborted / no-signal cases cleanup is a no-op.
function _callerAbortPromise(sig) {
  if (!sig) return { promise: null, cleanup: () => {} };
  if (sig.aborted) {
    return {
      promise: Promise.reject(Object.assign(new Error('Scrape cancelled'), { code: 'CANCELLED' })),
      cleanup: () => {},
    };
  }
  let handler;
  const promise = new Promise((_, reject) => {
    handler = () => reject(Object.assign(new Error('Scrape cancelled'), { code: 'CANCELLED' }));
    sig.addEventListener('abort', handler, { once: true });
  });
  const cleanup = () => sig.removeEventListener('abort', handler);
  return { promise, cleanup };
}

// `emit` is the injected event sink — see makeWindowEmitter / _normalizeEmit.
// It replaced a positional `mainWindow` BrowserWindow (U5).
async function runScraper(accountId, platform, emit, overrides = {}, signal = null) {
  const emitEvent = _normalizeEmit(emit, 'runScraper');
  const basePlatform = getBasePlatform(platform);
  const maxPostsKey = _coalesceMaxPostsKey(overrides.maxPosts);

  // Exact-duplicate coalescing — uses the concrete platform_key so `instagram`
  // and `instagram_2` are separate jobs. Repeated identical invocations
  // (e.g. double-click on "Scrape now") reuse the live record instead of
  // queuing a second browser session.
  //
  // DEFECT 1 fix: attach the new caller's signal to the existing record so:
  //   (a) The caller can cancel its OWN view via Promise.race without
  //       aborting the shared scrape (which would cancel ALL sharers).
  //   (b) The shared scrape's scrapeAc only fires when ALL sharer signals
  //       have aborted — never on just one.
  //   (c) H1 cancelScrapesForAccount still fires scrapeAc directly, unaffected.
  const launchKey = _scrapeLaunchKey(accountId, platform, maxPostsKey);
  const existing = _inFlightScrapes.get(launchKey);
  if (existing) {
    // Attach this caller's signal to the sharer set so the shared scrape
    // aborts only when every sharer has bailed.
    if (signal) {
      existing.sharerSignals.add(signal);
      const onCallerAbort = () => {
        existing.sharerSignals.delete(signal);
        // If ALL sharer signals have now aborted, abort the shared scrape.
        if (existing.sharerSignals.size === 0) {
          existing.scrapeAc.abort();
        }
      };
      signal.addEventListener('abort', onCallerAbort, { once: true });
      // When the underlying scrape settles, clean up this listener regardless.
      existing.promise.then(
        () => signal.removeEventListener('abort', onCallerAbort),
        () => signal.removeEventListener('abort', onCallerAbort),
      );
    }
    // Return this caller's isolated view: race shared promise vs own abort.
    const { promise: callerAbortPromise, cleanup: callerAbortCleanup } = _callerAbortPromise(signal);
    if (callerAbortPromise) {
      const raced = Promise.race([existing.promise, callerAbortPromise]);
      // Clean up the abort listener when the race settles (success or failure),
      // so the listener does not accumulate on the signal (DEEP-028).
      raced.then(callerAbortCleanup, callerAbortCleanup);
      return raced;
    }
    return existing.promise;
  }

  // --- First caller for this launchKey — establish the shared scrape. ---

  // The scrapeAc is the internal abort controller for _runScraperInternal.
  // It is shared across all coalescers, but only aborted when ALL sharer
  // signals abort or when H1 cancelScrapesForAccount fires externally.
  const internalScrapeAc = new AbortController();

  // Track the first caller's own signal in the sharer set.
  const sharerSignals = new Set();
  if (signal) {
    sharerSignals.add(signal);
    // If the first caller aborts and there are no other sharers, abort the scrape.
    const onFirstCallerAbort = () => {
      sharerSignals.delete(signal);
      if (sharerSignals.size === 0) {
        internalScrapeAc.abort();
      }
    };
    signal.addEventListener('abort', onFirstCallerAbort, { once: true });
    // Cleaned up when the scrape settles (see cleanup below).
  }

  // Shared-session serialization: for browser-based platforms that share a
  // single storage.json across all handles, chain after any in-flight scrape
  // on the same base. The returned promise reflects THIS scrape; the chain
  // tail (held inside withSharedSession) is the lock so the next entrant knows
  // where to await. Different bases (ig vs fb vs tt) remain parallel.
  //
  // _runScraperInternal now receives internalScrapeAc.signal as the signal so
  // that cancellation is driven by the shared controller (invariant B), NOT
  // directly by a single caller's signal.
  let runPromise;
  // PLAN-TEAM-SYNC (owner 2026-10-19): with team capture on, a Spotify Web API
  // sweep writes Spotify partition rows only under the team's Spotify lease and
  // publishes them; held by a teammate (or no lease) -> skipped, never written.
  // Sync-wire fix round 4: the main computer's unleased sweep before the team
  // cutover takes the same route (its counted unleased branch), so a seed run,
  // the cutover's drain and its re-plan all see it while it runs.
  //
  // 1.9 Plan E B11: the cheap local checks run BEFORE the lease is asked for.
  // A Mac that may not collect (an installed app) or has no Spotify
  // credentials never takes the team's Spotify lease, so it cannot hold it
  // while it catches up and fails, and never blocks the Mac that should sweep.
  // A refusal or a skip settles the same record a run would (same coalescing,
  // scrape-gate and cleanup); the checks in _runScraperInternal stay for the
  // unleased routes.
  if (basePlatform === 'spotify' && (_serviceLeaseRequired(basePlatform) || _unleasedTeamWrite(basePlatform))) {
    runPromise = _afterSweepPreflight(basePlatform, accountId, () => _runUnderServiceLeaseOrSkip(basePlatform, accountId,
      () => {
        // Respect a cancellation that arrived while the sweep waited on the
        // cutover hold or the lease (round-4 verifier, non-blocking 1).
        if (internalScrapeAc.signal.aborted) {
          const e = new Error('Scrape cancelled');
          e.code = 'CANCELLED';
          throw e;
        }
        return _runScraperInternal(accountId, platform, basePlatform, emitEvent, overrides, internalScrapeAc.signal);
      },
      { emit: emitEvent, platform }));
  } else if (SHARED_SESSION_BASES.has(basePlatform)) {
    runPromise = withSharedSession(basePlatform, () => {
      // Respect a cancellation that arrived while we were queued.
      if (internalScrapeAc.signal.aborted) {
        const e = new Error('Scrape cancelled');
        e.code = 'CANCELLED';
        throw e;
      }
      return _runScraperInternal(accountId, platform, basePlatform, emitEvent, overrides, internalScrapeAc.signal);
    });
  } else {
    runPromise = _runScraperInternal(accountId, platform, basePlatform, emitEvent, overrides, internalScrapeAc.signal);
  }

  // Store the record for coalescing callers.
  const record = { promise: runPromise, scrapeAc: internalScrapeAc, sharerSignals };
  _inFlightScrapes.set(launchKey, record);

  // Register this scrape with the scrape-gate so a destructive mutation for
  // this account (removeAccount / per-platform purge / importWorkspace) can
  // quiesce (cancel + wait for drain) before deleting or replacing data.
  // This is on the non-coalesced path only — the early `if (existing) return`
  // above returns before here, so a coalesced second caller does not
  // double-count the active scrape.
  scrapeGate.beginScrape(accountId);
  runPromise.then(
    () => scrapeGate.endScrape(accountId),
    () => scrapeGate.endScrape(accountId),
  );

  const cleanup = () => {
    if (_inFlightScrapes.get(launchKey) === record) _inFlightScrapes.delete(launchKey);
    // Remove the first caller's abort listener if it was registered.
    if (signal) {
      sharerSignals.delete(signal);
    }
  };
  runPromise.then(cleanup, cleanup);

  // STANDALONE single-platform scrape (e.g. "Scrape now" on one platform) → auto-sync
  // this account so the sheet reflects the just-scraped platform. A full-account batch
  // (runAllScrapers) and the scheduler pass overrides.parentRunId and sync ONCE at the
  // end, so we must NOT also sync per-platform here (would be N+1 syncs). The sync is a
  // full-rewrite from the DB, so only the scraped posts move (fresh lastEnrichedAt);
  // everything else is rewritten identically.
  if (!overrides || !overrides.parentRunId) {
    runPromise.then(
      (res) => { if (res) _autoSyncSheets(accountId).catch((err) => log.warn(`[scraper-runner] sheets auto-sync skipped: ${err.message}`)); },
      () => { /* scrape failed/cancelled — no sync */ }
    ).catch(() => {});
  }

  // First caller gets an isolated view too: race shared vs own abort.
  const { promise: callerAbortPromise, cleanup: callerAbortCleanup } = _callerAbortPromise(signal);
  if (callerAbortPromise) {
    const raced = Promise.race([runPromise, callerAbortPromise]);
    // Clean up the abort listener when the race settles (success or failure),
    // so the listener does not accumulate on the signal (DEEP-028).
    raced.then(callerAbortCleanup, callerAbortCleanup);
    return raced;
  }
  return runPromise;
}

/**
 * 1.9 Plan E B11: the local checks a sweep must pass before it asks for the
 * team's service lease. The same checks _runScraperInternal makes, in the same
 * order: the collection switch, the ToS guard, then (Spotify only) whether the
 * scraper module says it is configured. No network, no writes.
 *   -> { run: true } | { run: false, skip: true } (Spotify not configured)
 * Throws exactly what collectionSwitch.assertLocalCollectionEnabled('scrape')
 * and tosGuard.assertCollectionAllowed(basePlatform, 'scrape') throw.
 */
function _sweepPreflight(basePlatform) {
  collectionSwitch.assertLocalCollectionEnabled('scrape');
  tosGuard.assertCollectionAllowed(basePlatform, 'scrape');
  if (basePlatform === 'spotify' && !_spotifyConfigured()) return { run: false, skip: true };
  return { run: true };
}

/**
 * The leased sweep, only once _sweepPreflight passes. A refusal is the
 * preflight's own throw (a rejected promise); a skip is null, as the same
 * check in _runScraperInternal returns. Either way runLeased is never called,
 * so the team's lease is never asked for.
 */
function _afterSweepPreflight(basePlatform, accountId, runLeased) {
  let pre;
  try { pre = _sweepPreflight(basePlatform); } catch (err) { return Promise.reject(err); }
  if (!pre.run) {
    log.info(`[scraper-runner] skipping Spotify for ${accountId} — no client credentials configured (using captures/CSV imports); the team lease was not asked for`);
    return Promise.resolve(null);
  }
  return runLeased();
}

/**
 * Is the optional Spotify API connector configured? Asks the SCRAPER MODULE
 * (the same module the runner will execute, and the one tests stub via
 * require.cache), not electron/spotify/client directly. A stub without
 * isConfigured, or a module that cannot load, counts as configured so the
 * scraper decides (preserves the test DI seam).
 */
function _spotifyConfigured() {
  try {
    const scraperMod = require('../src/scrapers/spotify.js');
    if (typeof scraperMod.isConfigured === 'function') return scraperMod.isConfigured();
  } catch (_) { /* scraper module unavailable — fall through to scraper */ }
  return true;
}

// `emit` here is ALREADY normalized by runScraper — it is always a function.
function _serviceLeaseRequired(basePlatform) {
  try { return require('./team/service-lease-run').leaseRequiredFor(basePlatform); } catch (_) { return false; }
}

/**
 * Sync-wire fix round 4: true when team capture is on and a write of
 * `basePlatform` is unleased only because this is the main computer before the
 * team cutover, or a cutover being recorded holds unleased writes. Such a run
 * must go through runUnderServiceLease's counted unleased branch (it waits for
 * the hold, then decides). False with team capture off: nothing changes.
 */
function _unleasedTeamWrite(basePlatform) {
  try {
    const tc = require('./capture/team-capture');
    if (!tc.teamConfig().enabled) return false;
    return tc.unleasedReason(basePlatform) === true || tc.unleasedHeld() === true;
  } catch (_) { return false; }
}

/**
 * The run under the service lease; a refused lease is a skip (null), nothing
 * written. Sync-wire fix round 2: the skip is no longer silent. It is logged
 * as a warning and told to the user through the run's progress sink in the
 * refusal's own words (`skipped: true`), because a Spotify daily snapshot
 * that is skipped cannot be taken again later.
 *   opts { emit, platform }  the runner's normalized sink and platform key
 */
async function _runUnderServiceLeaseOrSkip(basePlatform, accountId, run, { emit = null, platform = null } = {}) {
  const { runUnderServiceLease } = require('./team/service-lease-run');
  const r = await runUnderServiceLease({ service: basePlatform, accountId, commit: run, label: 'sweep' });
  if (r.ok) {
    if (r.shareError) log.warn(`[scraper-runner] ${basePlatform} sweep for ${accountId} saved, not shared: ${r.shareError}`);
    return r.value;
  }
  if (r.committed === false) throw Object.assign(new Error(r.error || r.code), { code: r.code });
  log.warn(`[scraper-runner] skipping ${basePlatform} for ${accountId}: team lock not taken (${r.code}); nothing written`);
  if (typeof emit === 'function') {
    const words = typeof r.error === 'string' && r.error ? r.error : 'The team lock was not available, so nothing was saved.';
    try {
      emit('scrape:progress', {
        accountId, platform: platform || basePlatform, skipped: true, code: r.code || null,
        message: `The ${basePlatform === 'spotify' ? 'Spotify' : basePlatform} sweep was skipped: ${words}`,
      });
    } catch (_) { /* the skip is still logged */ }
  }
  return null;
}

async function _runScraperInternal(accountId, platform, basePlatform, emit, overrides, signal) {
  // Early tombstone guard: account just deleted, skip silently.
  if (store.isTombstoned(accountId)) {
    log.info(`[scraper-runner] skipping scrape for tombstoned account ${accountId}`);
    return null;
  }

  const settings = store.loadSettings();
  const { accounts } = store.loadAccounts();
  const account = accounts.find(a => a.id === accountId);

  if (!account) throw new Error('Account not found: ' + accountId);

  const platformConfig = account.platforms[platform];
  if (!platformConfig || !platformConfig.enabled) {
    throw new Error(`Platform ${platform} not enabled for ${account.name}`);
  }

  // ToS kill-switch: refuse to dispatch a blocked collector BEFORE any run row,
  // browser navigation, or network request. Throws E_TOS_BLOCKED for
  // browser-controlled / unofficial-endpoint / Apify platforms unless the escape
  // hatch (ALLOW_LEGACY_COLLECTION=1) is set. Placed alongside the other early
  // throws so no run/registry state is created for a blocked platform.
  // See electron/tos-guard.js and docs/oauth-migration/RESEARCH.md.
  //
  // 154-1 — collection hard-disable. This is the runner's ONE funnel: every
  // scrape entry point (runScraper / runAllScrapers / runAllAccounts /
  // runScheduledScrapes, and the comments chase that follows a scrape) lands
  // here before any run row, browser navigation, or network request. Placed
  // immediately before the ToS assertion so both refusals share one boundary
  // and neither can be reached around. See electron/collection-switch.js.
  collectionSwitch.assertLocalCollectionEnabled('scrape');
  tosGuard.assertCollectionAllowed(basePlatform, 'scrape');

  // Optional-integration skip — BEFORE any run row is written.
  //
  // Spotify is an optional API connector. When the user has not saved Client ID /
  // Client Secret (they are using Spotify-for-Artists passive captures and CSV
  // imports instead), the Spotify scraper throws SPOTIFY_NOT_CONFIGURED. That
  // throw previously caused a failed run row to be written and the Health screen
  // to show a red "Spotify client credentials not saved" failure — even though
  // the user *intentionally* has no credentials. An unconfigured optional
  // integration is a non-event, not a failure.
  //
  // We check isConfigured() here, at the same pre-run-row boundary used by the
  // ToS guard, so no run row is created for an unconfigured Spotify platform.
  // The null return is the same shape returned for a tombstoned-account skip —
  // the orchestrator (runAllScrapers / runScheduledScrapes) treats null as a
  // quiet success and does not set hadErrors.
  //
  // If credentials ARE configured (isConfigured() === true) but are invalid
  // (wrong key, revoked, etc.), the scraper will still run and fail loudly with
  // a proper failed run row — that case is intentionally unchanged.
  // The leased route (runScraper) makes the same check first (_sweepPreflight).
  if (basePlatform === 'spotify') {
    if (!_spotifyConfigured()) {
      log.info(`[scraper-runner] skipping Spotify for ${accountId} — no client credentials configured (using captures/CSV imports)`);
      return null;
    }
  }

  // Each run gets a UUID; every progress event and usage-log entry carries it
  // so the renderer can correlate events to the right scrape.
  const runId = _newRunId();
  const startTime = Date.now();
  const runType = overrides.runType || RUN_TYPE.dashboard;
  mirrorInsertRun({
    id: runId,
    accountId,
    platformKey: platform,
    basePlatform,
    runType,
    startedAt: new Date().toISOString(),
    meta: { scrapeId: null, parentRunId: overrides.parentRunId || null },
  });
  _broadcastActivityUpdate('start', runId);

  // Send progress (stamped with runId for cross-module traceability).
  // Channel name and payload shape are unchanged from the mainWindow version;
  // the absent/destroyed-window guard now lives inside the injected sink.
  const sendProgress = (msg, extra = {}) => {
    emit('scrape:progress', {
      accountId,
      platform,
      message: msg,
      runId,
      ...extra,
    });
  };

  const displayName = platformConfig.label || platformConfig.username || platform;
  sendProgress(`Starting ${displayName} scrape...`);

  // For browser-based platforms: quick check that a session directory exists before
  // launching the browser. Full cookie verification happens inside the scraper itself.
  //
  // The per-launch coalescing guard in runScraper covers this check through the
  // terminal save/error path for the same effective account/platform request.
  // A user can still delete a session after this check, in which case the
  // scraper reports the typed E_SESSION_MISSING / E_SESSION_HANDLE_INVALID
  // error for the UI to classify.
  // Under the platform-scoped session model one shared storage.json per
  // platform satisfies every artist that uses it. The per-artist handle is
  // still validated (target identity) but we no longer branch the storage
  // path on it. A session connected once for any IG artist is enough for
  // every other IG artist in the workspace.
  if (basePlatform === 'instagram') {
    const fs = require('fs');
    const { sharedSessionStoragePath } = require('./sessions');
    const username = platformConfig.username;
    if (username) {
      const storageFile = sharedSessionStoragePath('instagram', app.getPath('userData'));
      if (!fs.existsSync(storageFile)) {
        const e = new Error('Instagram session not connected. Open the artist drawer and click Connect next to Instagram, or use Usage & Debug → Browser sessions.');
        e.code = 'E_SESSION_MISSING';
        throw e;
      }
      sendProgress('Instagram: starting browser scrape...');
    }
  }

  if (basePlatform === 'facebook') {
    const fs = require('fs');
    const { sharedSessionStoragePath } = require('./sessions');
    const pageId = (platformConfig.pageId || platformConfig.username || '').trim();
    if (pageId) {
      const storageFile = sharedSessionStoragePath('facebook', app.getPath('userData'));
      if (!fs.existsSync(storageFile)) {
        const e = new Error('Facebook session not connected. Open the artist drawer and click Connect next to Facebook, or use Usage & Debug → Browser sessions.');
        e.code = 'E_SESSION_MISSING';
        throw e;
      }
      sendProgress('Facebook: starting browser scrape...');
    }
  }

  if (basePlatform === 'tiktok') {
    const fs = require('fs');
    const { sharedSessionStoragePath } = require('./sessions');
    const ttUsername = platformConfig.username;
    if (ttUsername) {
      const storageFile = sharedSessionStoragePath('tiktok', app.getPath('userData'));
      if (fs.existsSync(storageFile)) {
        sendProgress('TikTok: starting browser scrape (session active)...');
      } else {
        sendProgress('TikTok: starting browser scrape (no session — public profile)...');
      }
    }
  }

  // A1 (3.5): build a known-post index (id → prior metrics + capture time)
  // from the last successful scrape so the scraper can do a metrics-only
  // refresh of already-logged posts instead of a full per-post page visit
  // each run. This mirrors how comments-runner injects `cachedPosts` /
  // `commentCache`. The scraper treats this as a hint: when in doubt (no
  // prior metrics, stale, missing) it falls back to a full enrich, so a
  // genuinely-new post is never dropped.
  let postIndex = null;
  try {
    if (typeof store.loadLatestData === 'function') {
      const latestData = store.loadLatestData(accountId);
      const prev = latestData && latestData[platform];
      if (prev && Array.isArray(prev.recent_posts) && prev.recent_posts.length > 0) {
        // Each entry's lastCaptured = that post's OWN last-enriched time (per-post),
        // NOT the snapshot's scraped_at. Previously every post was stamped with the
        // shared snapshot time, so a followers/snapshot run every ~10 min kept every
        // post permanently "fresh" → the skip-cache always hit → engagement froze at
        // the first-enriched value. See buildPostIndexFromRecent.
        const { buildPostIndexFromRecent } = require('../src/scrapers/custom-scraper-helpers');
        postIndex = buildPostIndexFromRecent(prev.recent_posts);
      }
    }
  } catch (_) { /* cache miss is fine — scraper does a full enrich */ }

  // WU-B11 completion: resolve the official-API identity linked to THIS
  // account (assetId/igUserId for Instagram, assetId/pageId for Facebook,
  // openId for TikTok) from the encrypted secret store. The connector
  // scrapers dispatch on these fields (client.isConfigured(...)) — without
  // them the Graph/Display API paths were unreachable in production. Strictly
  // accountId-scoped inside the resolver; null → legacy path exactly as before.
  let apiIdentity = null;
  try {
    const { resolveApiIdentity } = require('./connections/api-identity');
    apiIdentity = resolveApiIdentity({
      basePlatform,
      accountId,
      username: platformConfig.username || null,
      // Linked accounts (2026-09-01): the platform ROW ('tiktok_2' for a second
      // persona) so each row resolves to its own credential.
      platformKey: platform,
    });
    if (apiIdentity) {
      log.info(`[scraper-runner] ${basePlatform}: official-API identity resolved for ${accountId} — API path eligible`);
    }
  } catch (_) { /* resolver is best-effort — legacy path remains */ }

  // Build config object to pass explicitly to the scraper
  const scraperConfig = {
    apifyToken: settings.apifyToken,
    youtubeApiKey: settings.youtubeApiKey,
    // A1 (3.5): known-post index for metrics-only refresh (see above).
    postIndex,
    // Facebook exact-followers (Bug 6.5). The scraper falls back to its
    // rounded DOM aria-label path if these are absent.
    facebookAccessToken: settings.facebookAccessToken || '',
    facebookManualFollowers: (settings.facebookManualFollowers && typeof settings.facebookManualFollowers === 'object')
      ? settings.facebookManualFollowers
      : {},
    userDataPath: app.getPath('userData'),
    // API identity fields (assetId/igUserId/pageId/openId) overlay the stored
    // platform config — they never collide with accounts.json keys
    // ({ enabled, username, label, url, ... }) and flip the connector
    // scrapers' dispatch to the official API path when a linked credential
    // exists for this artist.
    platform: { ...platformConfig, ...(apiIdentity || {}) },
    maxPosts: _clampMaxPosts(overrides.maxPosts, defaultConfig.scrape?.maxPostsPerPlatform),
    artist: account.name,
    runId,
    // Scrapers can emit structured progress (e.g. {phase:'enrich', current, total})
    // which the renderer renders as "n/total" in the in-flight banner.
    onProgress: (payload) => {
      if (!payload || typeof payload !== 'object') return;
      const { phase, current, total } = payload;
      const summary = (Number.isFinite(current) && Number.isFinite(total))
        ? `${displayName}: ${phase || 'progress'} ${current}/${total}`
        : `${displayName}: ${phase || 'progress'}`;
      sendProgress(summary, { step: { phase, current, total } });
    },
    // ── LIVE OFFICIAL-API CONNECTOR CONFIG (Track B / TRACK-B-OAUTH.md §1.3) ─────
    // Three-line state changes for the four connectors that are live after the
    // sanctioning pass (tos-guard change + ALLOWED_PLATFORMS check + this block):
    //
    //   bluesky  — keyless; handle/username read from config.platform above;
    //              no credentials (AT Protocol public AppView, no auth required).
    //
    //   spotify  — client_credentials; artist ID from config.platform.url /
    //              config.platform.artistId / config.platform.username; client
    //              id + secret read from Electron safeStorage (secret-store) by
    //              electron/spotify/client.js on every call — never passed in
    //              plain text over this config object.
    //              Dispatch decision is made inside the scraper: spotify.js
    //              requires electron/spotify/client at module load and calls
    //              isConfigured() at scrape time; no config flag needed here.
    //
    //   twitch   — app access token; clientId + clientSecret read from
    //              settings.json by electron/twitch/helix.js; unchanged.
    //
    //   youtube  — Data API key in youtubeApiKey above; Analytics/Reporting OAuth
    //              per-channel refresh token in secret-store, read by
    //              electron/youtube/analytics-client.js via isConfigured(channelId).
    //              channelId awareness: config.platform.channelId (explicit) or
    //              config.platform.username (handle fallback) — both carried via
    //              config.platform above; stampAnalyticsProvenance() in the scraper
    //              reads config.platform.channelId to decide the provenance stamp.
    // ────────────────────────────────────────────────────────────────────────────
  };

  // Register this scrape in the cancellation registry
  const scrapeId = _newScrapeId();
  const scrapeAc = new AbortController();
  // Combine caller's parent signal with this scrape's own controller
  const combinedSignal = signal
    ? AbortSignal.any([signal, scrapeAc.signal])
    : scrapeAc.signal;
  // `platform` is the CONCRETE platform_key (e.g. `instagram_2`), so a
  // per-platform cancel can target exactly this scrape.
  _activeScrapes.set(scrapeId, { ac: scrapeAc, accountId, runId, platform });

  // Build an abort promise so we can race it against the scraper
  let abortReject;
  const abortPromise = new Promise((_, reject) => { abortReject = reject; });
  const abortHandler = () => abortReject(Object.assign(new Error('Scrape cancelled'), { code: 'CANCELLED' }));
  combinedSignal.addEventListener('abort', abortHandler, { once: true });

  if (!ALLOWED_PLATFORMS.includes(basePlatform)) {
    _activeScrapes.delete(scrapeId);
    combinedSignal.removeEventListener('abort', abortHandler);
    throw new Error(`Unknown platform: ${basePlatform}`);
  }

  const scraperPath = path.join(__dirname, '..', 'src', 'scrapers', `${basePlatform}.js`);

  try {
    scraperConfig.signal = combinedSignal;
    const scraper = require(scraperPath);
    sendProgress(`Running ${platform} scraper...`);
    const rawResult = await Promise.race([scraper.scrape(scraperConfig), abortPromise]);

    // Re-check cancellation + tombstone AFTER the scrape returns but BEFORE we
    // commit anything. The user may have cancelled or deleted the account
    // while the browser was still flushing.
    if (combinedSignal.aborted) {
      throw Object.assign(new Error('Scrape cancelled'), { code: 'CANCELLED' });
    }
    if (store.isTombstoned(accountId)) {
      log.info(`[scraper-runner] skipping save for tombstoned account ${accountId}`);
      mirrorFinishRun({ id: runId, status: STATUS.cancelled, finishedAt: new Date().toISOString(), durationMs: Date.now() - startTime, errorMessage: 'account tombstoned' });
      _broadcastActivityUpdate('finish', runId);
      return null;
    }

    if (!rawResult || typeof rawResult !== 'object') {
      throw new Error(`${platform} scraper returned no data`);
    }

    sendProgress(`Normalizing ${displayName} data...`);
    const normalizedResult = normalizeResult(basePlatform, rawResult);

    mirrorInsertRawResult({
      runId,
      accountId,
      platformKey: platform,
      basePlatform,
      rawJson: rawResult,
      normalizedJson: normalizedResult,
      capturedAt: new Date().toISOString(),
    });

    sendProgress(`Saving ${platform} data...`);

    // Final tombstone check immediately before write — store.saveAnalyticsData
    // also guards internally, but skipping here avoids doing the work.
    if (store.isTombstoned(accountId)) {
      log.info(`[scraper-runner] skipping save for tombstoned account ${accountId}`);
      mirrorFinishRun({ id: runId, status: STATUS.cancelled, finishedAt: new Date().toISOString(), durationMs: Date.now() - startTime, errorMessage: 'account tombstoned' });
      _broadcastActivityUpdate('finish', runId);
      return null;
    }
    // W2 (accuracy toggle): scrapingPreferExact defaults to true (existing behavior).
    // When explicitly false, choosePreferredEntry skips tier comparison so a fresher
    // rounded scrape may update the stored number even if an older exact entry exists.
    const preferExact = settings.scrapingPreferExact !== false;
    // P1a: `saveAnalyticsData` returns `{ filePath, entry }`, where `entry` is
    // the snapshot ACTUALLY persisted (possibly the pre-existing one, when
    // choosePreferredEntry refused a partial overwrite). The observations
    // projection further down mints from that entry, never from the incoming
    // `normalizedResult`. Defensive read: a tombstoned account returns null.
    const saveReceipt = await store.saveAnalyticsData(accountId, platform, normalizedResult, { preferExact });
    const persistedEntry = (saveReceipt && saveReceipt.entry) || null;
    _recordSocialFreshness({ accountId, platform, basePlatform, normalizedResult, runId });
    // Drift canary (D-distribution-25/26): surface a silently-broken scrape —
    // a missing required field, a metric that dropped to 0 versus its recent
    // baseline, or 3 empty captures in a row — as a health_event. Never throws;
    // the snapshot above has already persisted regardless.
    try {
      runDriftCanary({ accountId, platformKey: platform, basePlatform, normalizedResult, runId });
    } catch (canaryErr) {
      log.warn('[scraper-runner] drift canary failed (ignored):', canaryErr && canaryErr.message);
    }

    // YouTube Music: ALSO feed the scraped per-track plays into the Discography
    // (release_metric_points), so the releases page shows a YouTube Music column
    // alongside the CSV-imported Spotify/Apple/YouTube totals. Maps off the RAW
    // result (normalizeResult strips the per-track plays/album), is idempotent
    // per UTC day, and never throws — a discography hiccup must not fail the run
    // whose snapshot already persisted above.
    if (basePlatform === 'youtubemusic') {
      try {
        const disc = await ingestYoutubeMusicDiscography(accountId, rawResult);
        if (disc && disc.count) {
          log.info(`[scraper-runner] youtubemusic discography: ${disc.count} release(s) for ${accountId}`);
        }
      } catch (discErr) {
        log.warn(`[scraper-runner] youtubemusic discography ingest skipped: ${discErr && discErr.message}`);
      }
    }

    // SoundCloud: ALSO feed the scraped per-track playback_count into the
    // Discography (release_metric_points), mirroring the youtubemusic hook
    // above. Maps off the RAW result (normalizeResult strips per-track plays),
    // is idempotent per UTC day, and never throws — a discography hiccup must
    // not fail the run whose snapshot already persisted above. SoundCloud stays
    // follower-based (NOT a STREAMING_BASE); this only populates the releases
    // page, leaving the trends/dashboard classification alone.
    if (basePlatform === 'soundcloud') {
      try {
        const disc = await ingestSoundcloudDiscography(accountId, rawResult);
        if (disc && disc.count) {
          log.info(`[scraper-runner] soundcloud discography: ${disc.count} release(s) for ${accountId}`);
        }
      } catch (discErr) {
        log.warn(`[scraper-runner] soundcloud discography ingest skipped: ${discErr && discErr.message}`);
      }
    }

    // Generic audience demographics / geo ingest (SHARED-7 / IG-PROV-1).
    // Any connector that emits demographics_source:'api' + demographics / geo
    // on its raw envelope (e.g. Instagram Graph API, future Facebook, TikTok)
    // is ingested here into audience_demographics + audience_geo with source:'api'.
    // The check is envelope-shape-driven — no platform-name special-casing —
    // so new connectors that adopt the same envelope shape work automatically.
    // Idempotent (latest-wins upsert); never throws so a demographics failure
    // cannot fail the run whose snapshot already persisted above.
    if (rawResult && rawResult.demographics_source === 'api' &&
        (rawResult.demographics || rawResult.geo)) {
      try {
        const demo = ingestInstagramDemographics(accountId, rawResult, { platformKey: basePlatform });
        if (demo && demo.ok) {
          log.info(`[scraper-runner] ${basePlatform} demographics: ${demo.demographics} demographic rows, ${demo.geo} geo rows for ${accountId}`);
        }
      } catch (demoErr) {
        log.warn(`[scraper-runner] ${basePlatform} demographics ingest skipped: ${demoErr && demoErr.message}`);
      }
    }

    // A4 (3.5): backfill the platform handle from the scraped display name.
    // Spotify (and any scraper that emits `username`) returns the artist NAME in
    // the result; the scrapers tab + activity feed should label by that name
    // instead of an opaque artist id or a pasted URL. Persist it when the stored
    // username is (a) empty, (b) the opaque artist id we just scraped, or (c) a
    // URL — but NEVER overwrite a real user-set handle. Guarded + idempotent;
    // any failure is swallowed so it never fails the run.
    //
    // U3c / OG-6 HARDENING — the identity-aware guard on the line below.
    // ------------------------------------------------------------------
    // This block is the ONE pre-existing scrape→config backfill in the tree,
    // and it is an identity hazard exactly as written. Its `isUrl` arm fires on
    // any value containing `://`, so a `youtubemusic` slot re-pasted as
    // `https://music.youtube.com/channel/UC…` would have its SOLE identity
    // anchor replaced by the display name `Elias Thorne III` and become
    // unbackfillable from the accounts store. Both live rows survive today only
    // by the accident of having been pasted scheme-less.
    //
    // `deriveExternalKeyFromValue` asks the only question that matters here —
    // does a resolvable `external_key` derive from the value we are about to
    // destroy? — against every field semantic the platform's rule authorizes,
    // because the FIELD does not settle it (the live anchors sit in `username`,
    // a handle-semantic field, and are readable only by the profile-URL
    // normalizer). It is used solely to REFUSE a write, so it can never widen
    // what converges; the derivation itself stays the single `deriveIdentity`.
    try {
      const scrapedHandle = (normalizedResult.username || '').trim();
      const scrapedId = (normalizedResult.artist_id || '').trim();
      if (scrapedHandle) {
        const { accounts: freshAccounts } = store.loadAccounts();
        const freshAccount = freshAccounts.find(a => a.id === accountId);
        const pc = freshAccount && freshAccount.platforms && freshAccount.platforms[platform];
        if (pc) {
          const existing = (pc.username || '').trim();
          const isUrl = /:\/\//.test(existing);
          const isOpaqueId = (scrapedId && existing === scrapedId) || /^[A-Za-z0-9]{22}$/.test(existing);
          const carriesIdentity = Boolean(deriveExternalKeyFromValue(basePlatform, existing));
          if (!carriesIdentity && (!existing || isUrl || isOpaqueId) && existing !== scrapedHandle) {
            pc.username = scrapedHandle;
            await store.updateAccount(freshAccount);
            log.info(`[scraper-runner] backfilled ${platform} username="${scrapedHandle}" for ${accountId}`);
          } else if (carriesIdentity && existing !== scrapedHandle) {
            log.info(`[scraper-runner] username backfill REFUSED for ${platform} on ${accountId}: the stored value derives a resolvable external_key and is an identity anchor`);
          }
        }
      }
    } catch (backfillErr) {
      log.warn(`[scraper-runner] username backfill skipped for ${platform}: ${backfillErr && backfillErr.message}`);
    }

    // U3c / OG-6: THE IDENTITY WRITE-BACK. Separate block, separate decision,
    // separate landing site — this one writes `pc.externalId` (plus its
    // provenance marker and its OG-9(b) first-observed timestamp), never
    // `pc.username`. It is write-once-on-first-observation; a captured id that
    // disagrees with a stored non-empty id, or that would out-rank an existing
    // resolvable identity on the slot, is a TYPED REFUSAL recorded for owner
    // adjudication and nothing is written. Every decision is made by the pure
    // planner in electron/v2/write-models/identity-writeback.js; this block only
    // loads, applies and persists through the sanctioned store path, because a
    // direct SQLite write to `account_platforms` is erased by the next mirror
    // pass. Never throws — a failure here must not fail a run whose snapshot
    // has already persisted.
    try {
      const decision = planIdentityWriteBack({
        platformKey: platform,
        platformConfig: (account.platforms && account.platforms[platform]) || null,
        payload: rawResult,
        now: new Date().toISOString(),
      });
      if (decision.action === IDENTITY_ACTION.WRITE) {
        const { accounts: freshAccounts } = store.loadAccounts();
        const freshAccount = freshAccounts.find(a => a.id === accountId);
        const pc = freshAccount && freshAccount.platforms && freshAccount.platforms[platform];
        // Re-plan against the FRESH config: the slot may have changed under us
        // between the scrape and this write, and the refuse-on-disagreement law
        // has to be evaluated against what is actually stored right now.
        const fresh = pc
          ? planIdentityWriteBack({
            platformKey: platform, platformConfig: pc, payload: rawResult, now: decision.first_observed_at,
          })
          : { action: IDENTITY_ACTION.NOOP };
        if (fresh.action === IDENTITY_ACTION.WRITE && applyIdentityWriteBack(pc, fresh)) {
          await store.updateAccount(freshAccount);
          log.info(`[scraper-runner] identity write-back: ${platform} externalId recorded for ${accountId} (${fresh.external_key}, first observed ${fresh.first_observed_at})`);
        } else if (fresh.action === IDENTITY_ACTION.REFUSE) {
          _surfaceIdentityRefusal(accountId, platform, fresh);
        }
      } else if (decision.action === IDENTITY_ACTION.REFUSE) {
        _surfaceIdentityRefusal(accountId, platform, decision);
      }
    } catch (identityErr) {
      log.warn(`[scraper-runner] identity write-back skipped for ${platform}: ${identityErr && identityErr.message}`);
    }

    // P1a — PROJECT THE PERSISTED SNAPSHOT'S PROFILE COUNTS INTO `observations`.
    //
    // PLACEMENT IS LOAD-BEARING: this must run AFTER the identity write-back
    // block above, because a first-ever scrape only gains its `externalId` (and,
    // via the backfill block, its `username`) in that block. `deriveIdentity`
    // reads exactly those fields, so projecting any earlier would resolve
    // `local:<accountId>` / `local_only` and drop the row forever under the
    // no-backfill ruling. Accounts are re-read here for the same reason: the
    // in-memory `account` predates the write-back.
    //
    // Only the org's designated evidence writer mints (the module calls
    // `resolveDeviceRole`); every other Mac no-ops. Never throws — a projection
    // failure must not fail a run whose snapshot has already persisted.
    try {
      const { accounts: projectionAccounts } = store.loadAccounts();
      const projectionAccount = (projectionAccounts || []).find(a => a.id === accountId) || account;
      const projection = projectScrapeObservations({
        accountId,
        platform,
        basePlatform,
        account: projectionAccount,
        persistedEntry,
        runId,
      });
      if (projection && (projection.minted || projection.duplicate)) {
        log.info(
          `[scraper-runner] observations projected for ${platform} on ${accountId}: ` +
          `${projection.minted} minted, ${projection.duplicate} duplicate`,
        );
      } else if (projection && projection.ok === false) {
        // A wholly-failed projection mints and duplicates nothing, so the info
        // line above would stay silent about it. Say it out loud instead.
        log.warn(
          `[scraper-runner] observation projection failed for ${platform} on ${accountId}: ` +
          `${projection.reason || 'unknown reason'} (${projection.failed || 0} metric(s) failed)`,
        );
      }
    } catch (projectionErr) {
      log.warn(`[scraper-runner] observation projection skipped for ${platform}: ${projectionErr && projectionErr.message}`);
    }

    // PHASE 2 — PROJECT THIS SCRAPE'S POST METRICS INTO `observations`.
    //
    // PLACEMENT IS LOAD-BEARING for the same reason the P1a block above is: the
    // subject is the ACCOUNT, derived by the one `deriveIdentity`, so this must
    // run AFTER the identity write-back or a first-ever scrape would resolve
    // `local:<accountId>` / `local_only` and drop the rows forever. It also
    // runs after the post index has been mirrored into `post_metric_points`,
    // which is the evidence it reads — filtered to THIS capture by
    // `captured_at = persistedEntry.scraped_at`.
    //
    // Accounts are re-read here rather than reusing the P1a block's read: that
    // one is block-scoped, and keeping the two projections independent means
    // neither can be broken by an edit to the other. Only the org's designated
    // evidence writer mints (the module calls `resolveDeviceRole`); every other
    // Mac no-ops. Never throws — a projection failure must not fail a run whose
    // snapshot has already persisted.
    try {
      const { accounts: postMetricAccounts } = store.loadAccounts();
      const postMetricAccount = (postMetricAccounts || []).find(a => a.id === accountId) || account;
      const postProjection = projectPostMetricObservations({
        accountId,
        platform,
        basePlatform,
        account: postMetricAccount,
        persistedEntry,
        runId,
      });
      if (postProjection && (postProjection.minted || postProjection.duplicate)) {
        log.info(
          `[scraper-runner] post-metric observations projected for ${platform} on ${accountId}: ` +
          `${postProjection.minted} minted, ${postProjection.duplicate} duplicate`,
        );
      } else if (postProjection && postProjection.ok === false) {
        log.warn(
          `[scraper-runner] post-metric observation projection failed for ${platform} on ${accountId}: ` +
          `${postProjection.reason || 'unknown reason'} (${postProjection.failed || 0} metric(s) failed)`,
        );
      }
    } catch (postProjectionErr) {
      log.warn(`[scraper-runner] post-metric observation projection skipped for ${platform}: ${postProjectionErr && postProjectionErr.message}`);
    }

    // U4 — EVALUATE THE FINDINGS ENGINE OVER THIS ACCOUNT'S CAPTURE HISTORY.
    //
    // PLACEMENT IS LOAD-BEARING: it runs AFTER the P1a projection above so the
    // evaluation sees a store this run has already contributed to.
    //
    // NOT WRITER-GATED, deliberately. The projection above mints EVIDENCE and
    // has exactly one author per org; findings are local recomputation over
    // that shared evidence and every device computes its own (R29(b)), so this
    // call has no role check. "Publish" means a device-local `findings` write
    // — the table is structurally unpublishable to sync (fail-closed permit
    // list), and neither R15 gossip nor R29(b) roster sync is wired here.
    //
    // `publishedAt` is minted HERE and nowhere else: the runner module, the
    // engine and the findings write model all read no clock, so this is the
    // single clock read in the whole chain. Never throws; a findings failure
    // must not fail a run whose snapshot has already persisted.
    try {
      const findings = runFindingsEvaluation({
        accountId,
        runId,
        publishedAt: new Date().toISOString(),
      });
      if (findings && findings.ok !== true) {
        log.warn(
          `[scraper-runner] findings evaluation did not publish for ${accountId}: ` +
          `${findings.reason || 'unknown reason'}`,
        );
      }
    } catch (findingsErr) {
      log.warn(`[scraper-runner] findings evaluation skipped for ${platform}: ${findingsErr && findingsErr.message}`);
    }

    // Chase a comments scrape for the platforms that support it. Runs as a
    // child of this post run (via parentRunId lineage). A comments failure
    // never fails the parent post scrape — surface it via the run mirror and
    // continue so the dashboard still gets fresh post data.
    // DEFECT 2 fix: the comments chase runs BEFORE mirrorFinishRun so the
    // parent post run record honestly reflects whether the chase threw a
    // non-cancel error (meta.commentsFailed). Status stays 'success' because
    // the post data was saved; commentsFailed is the honesty signal.
    let commentsFailed = false;
    // Phase 3: the chase's return value is kept so the comments→observations
    // projection below can read its `commentsSaved.saved_at` receipt. It stays
    // null on every path that did not save a comment snapshot (no chase, a
    // cancel, a failure, a tombstoned account), and the projection no-ops.
    let commentsChaseResult = null;
    if (overrides.runType !== RUN_TYPE.comments && overrides.skipComments !== true) {
      if (basePlatform === 'instagram' || basePlatform === 'tiktok' || basePlatform === 'facebook') {
        try {
          sendProgress(`Fetching comments for latest ${displayName} posts...`);
          const { runCommentsScrape } = require('./comments-runner');
          commentsChaseResult = await runCommentsScrape(accountId, platform, emit, { parentRunId: runId, maxPosts: 20, signal: combinedSignal });
        } catch (commentsErr) {
          if (commentsErr && (commentsErr.code === 'CANCELLED' || commentsErr.name === 'AbortError')) {
            sendProgress(`Comments scrape cancelled.`);
          } else {
            commentsFailed = true;
            log.warn(`[scraper-runner] comments scrape failed for ${platform}: ${commentsErr.message}`);
            sendProgress(`Comments scrape failed: ${commentsErr.message}`);
          }
        }
      }
    }

    // PHASE 3 — PROJECT THIS CAPTURE'S COMMENTS INTO `observations`.
    //
    // PLACEMENT IS LOAD-BEARING: it runs AFTER the comments chase above (the
    // rows it reads do not exist until `saveCommentData` → `mirrorComments`
    // has run) and BEFORE `mirrorFinishRun`, so the run record is still
    // written exactly once, with the same status and the same
    // `meta.commentsFailed` it would have had without this block. Nothing here
    // touches `commentsFailed`: a projection is not a collection outcome.
    //
    // The capture key is the comment snapshot's `saved_at`, NOT the post
    // snapshot's `scraped_at`. A run that chases comments reads TWO clocks and
    // conflating them would select zero rows; see the header of
    // v2/ingest/comment-observations.js.
    //
    // Accounts are re-read here rather than reusing an earlier block's read:
    // each projection stays independent, so neither can be broken by an edit to
    // the other. Only the org's designated evidence writer mints (the module
    // calls `resolveDeviceRole`); every other Mac no-ops. Never throws — a
    // projection failure must not fail a run whose snapshot has already
    // persisted.
    try {
      const commentsReceipt = commentsChaseResult && commentsChaseResult.commentsSaved;
      if (commentsReceipt) {
        const { accounts: commentAccounts } = store.loadAccounts();
        const commentAccount = (commentAccounts || []).find(a => a.id === accountId) || account;
        const commentProjection = projectCommentObservations({
          accountId,
          platform,
          basePlatform,
          account: commentAccount,
          commentsSnapshot: commentsReceipt,
          runId,
        });
        if (commentProjection && (commentProjection.minted || commentProjection.duplicate)) {
          log.info(
            `[scraper-runner] comment observations projected for ${platform} on ${accountId}: ` +
            `${commentProjection.minted} minted, ${commentProjection.duplicate} duplicate`,
          );
        } else if (commentProjection && commentProjection.ok === false) {
          log.warn(
            `[scraper-runner] comment observation projection failed for ${platform} on ${accountId}: ` +
            `${commentProjection.reason || 'unknown reason'} (${commentProjection.failed || 0} comment(s) failed)`,
          );
        }
      }
    } catch (commentProjectionErr) {
      log.warn(`[scraper-runner] comment observation projection skipped for ${platform}: ${commentProjectionErr && commentProjectionErr.message}`);
    }

    // Log usage (tombstone-aware inside usage-tracker)
    const cost = usageTracker.COST_ESTIMATES[basePlatform]?.total || 0;
    mirrorFinishRun({
      id: runId,
      status: STATUS.success,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - startTime,
      meta: { items: normalizedResult.recent_posts?.length || 0, ...(commentsFailed ? { commentsFailed: true } : {}) },
    });
    _broadcastActivityUpdate('finish', runId);

    usageTracker.logScrapeRun({
      accountId,
      accountName: account.name,
      platform,
      status: 'success',
      durationMs: Date.now() - startTime,
      estimatedCostUsd: cost,
      itemsScraped: normalizedResult.recent_posts?.length || 0,
      runId,
    });

    // Fire-and-forget creative-analysis auto-queue. Gated internally by
    // settings (creativeAnalysisEnabled + creativeAnalysisAutoQueue) and by
    // SUPPORTED_BASES inside the service. We only feed in posts that look
    // like video — images/carousels are not analyzable by the local lab.
    try {
      const creative = require('./creative-analysis').service;
      const videoPosts = (normalizedResult.recent_posts || []).filter((p) => {
        if (!p || !p.id || !p.url) return false;
        if (basePlatform === 'tiktok' || basePlatform === 'youtube') return true;
        return String(p.type || '').toLowerCase() === 'video';
      });
      for (const p of videoPosts) {
        creative.autoEnqueueAfterScrape({
          accountId,
          platformKey: platform,
          basePlatform,
          externalPostId: p.id,
          url: p.url,
        });
      }
    } catch (autoErr) {
      log.warn('[scraper-runner] creative auto-queue skipped:', autoErr && autoErr.message);
    }

    sendProgress(`${platform} scrape complete!`);
    return normalizedResult;
  } catch (e) {
    if (e.code === 'CANCELLED') {
      mirrorFinishRun({ id: runId, status: STATUS.cancelled, finishedAt: new Date().toISOString(), durationMs: Date.now() - startTime });
      _broadcastActivityUpdate('finish', runId);
      sendProgress(`${platform} scrape cancelled.`);
      throw e;
    }
    mirrorFinishRun({ id: runId, status: STATUS.failed, finishedAt: new Date().toISOString(), durationMs: Date.now() - startTime, errorMessage: e.message });
    _broadcastActivityUpdate('finish', runId);
    // HLTH1-DUP fix: do NOT mirror scraper failures into health_events. Scrape
    // failures are already canonical in scrape_runs and surfaced by the Health
    // screen's Attention section (_buildAttention) + failed24h count. Writing a
    // parallel source='scraper' health_event made every failure appear TWICE
    // (a scrape:<pKey>:<code> group AND a system:<pKey>:<code> group), double-
    // counting counts.attention and inflating counts.system7d. health_events
    // remains a live table for genuinely event-only failures (e.g. the
    // scrape-gate drain-timeout writer) that have no scrape_runs row.
    // Log failed usage (tombstone-aware inside usage-tracker)
    usageTracker.logScrapeRun({
      accountId,
      accountName: account.name,
      platform,
      status: 'failed',
      durationMs: Date.now() - startTime,
      estimatedCostUsd: 0,
      runId,
    });
    // Classify the error for a clearer user-facing message
    const msg = e.message || '';
    // A pre-classified userMessage (e.g. TIKTOK_THROTTLED_OR_CHALLENGED from the
    // profile and comments paths) is authoritative — it was set deliberately by
    // the scraper. Do NOT run the heuristic regex chain over it: the throttle
    // error embeds the original generic detail ("...may be private, suspended...")
    // in .message for logs, which would otherwise re-match the private/404 rule
    // and clobber the honest message right back to the misleading one.
    let friendlyMsg;
    if (e.userMessage && typeof e.userMessage === 'string') {
      friendlyMsg = e.userMessage;
    } else {
      friendlyMsg = msg;
      if (/INSTAGRAM_AUTH_REQUIRED/i.test(msg)) {
        friendlyMsg = 'Instagram session expired. Reconnect Instagram in Settings.';
      } else if (/FACEBOOK_AUTH_REQUIRED/i.test(msg)) {
        friendlyMsg = 'Facebook session expired. Reconnect Facebook in Settings.';
      } else if (/FACEBOOK_NO_DATA/i.test(msg)) {
        friendlyMsg = 'Facebook scrape returned no data. The page may be unavailable or the session expired — reconnect Facebook in Settings.';
      } else if (/401|unauthorized|invalid.*token|token.*invalid/i.test(msg)) {
        friendlyMsg = `Invalid Apify token — check your API key in Settings`;
      } else if (/429|rate.?limit|too many requests/i.test(msg)) {
        friendlyMsg = `Rate limited by ${platform} — try again in a few minutes`;
      } else if (/404|not.?found|no.?such.?user|account.*private|private.?account/i.test(msg)) {
        friendlyMsg = `${platform} account not found or is private`;
      } else if (/timeout|timed.?out|ECONNRESET|ETIMEDOUT/i.test(msg)) {
        friendlyMsg = `${platform} scrape timed out — check your internet connection`;
      } else if (/quota|credit/i.test(msg)) {
        friendlyMsg = `Apify credits exhausted — add more credits at apify.com`;
      }
    }
    const classifiedError = new Error(friendlyMsg);
    classifiedError.originalMessage = msg;
    classifiedError.runId = runId;
    throw classifiedError;
  } finally {
    _activeScrapes.delete(scrapeId);
    combinedSignal.removeEventListener('abort', abortHandler);
    // Standalone (non-bulk) scrape: no bulk `runOne` will consume the
    // per-platform cancel intent, so clear it here to avoid a stale key. For a
    // bulk-run child (parentRunId set) we intentionally LEAVE the key for the
    // run's `runOne` catch to consume exactly once — this finally runs during
    // unwinding, before the throw reaches runOne.
    if (!overrides || !overrides.parentRunId) {
      _cancelledPlatformKeys.delete(_platformCancelKey(accountId, platform));
    }
  }
}

async function runAllScrapers(accountId, emit, _parentSignal = null, _grandParentRunId = null) {
  const emitEvent = _normalizeEmit(emit, 'runAllScrapers');
  const { accounts } = store.loadAccounts();
  const account = accounts.find(a => a.id === accountId);
  if (!account) throw new Error('Account not found');

  const runId = _newRunId();
  const runStartTime = Date.now();
  const runAc = new AbortController();
  const runSignal = _parentSignal
    ? AbortSignal.any([_parentSignal, runAc.signal])
    : runAc.signal;
  // LEDGER BEFORE REGISTRY (S2-P8-P2 r1). `mirrorInsertRun` is a HARD write and
  // throws E_RUN_LEDGER_UNAVAILABLE when the run row cannot be written. The
  // `try { … } finally { _activeRuns.delete(runId) }` below only starts AFTER
  // this line, so registering first meant a ledger failure escaped past the
  // registration and left a phantom entry for a run that never existed: a later
  // cancelAllScrapes would sweep zero DB rows yet still see `_activeRuns.size > 0`
  // and emit a spurious activity broadcast, and the entry never went away.
  // Insert first — same order runScraper already uses (see the per-platform
  // mirrorInsertRun above) — so the throw leaves the registry untouched. Nothing
  // between the two is async, so there is no window in which the run is in the
  // ledger but not yet cancellable.
  mirrorInsertRun({ id: runId, accountId, platformKey: null, basePlatform: null, runType: RUN_TYPE.bulk, startedAt: new Date().toISOString(), meta: { parentRunId: _grandParentRunId } });
  _activeRuns.set(runId, { cancelled: false, ac: runAc, accountId });
  _broadcastActivityUpdate('start', runId);

  const results = {};
  const errors = {};
  const platformEntries = sortPlatformsForExecution(Object.keys(account.platforms))
    .filter(platform => account.platforms[platform]?.enabled)
    .map(platform => [platform, account.platforms[platform]]);

  let hadErrors = false;
  let wasCancelled = false;

  try {
    const shouldStop = () => {
      if (_activeRuns.get(runId)?.cancelled) wasCancelled = true;
      return wasCancelled;
    };
    const runOne = async (platform) => {
      if (shouldStop()) return;
      try {
        results[platform] = await runScraper(accountId, platform, emitEvent, { parentRunId: runId }, runSignal);
      } catch (e) {
        // Per-platform cancel (scrape:cancel-platform) fired for THIS platform
        // while the bulk run was live: skip it cleanly so the run stays alive
        // and its final status reflects only the platforms that actually ran.
        // Consume the intent exactly once. NOT a run-level cancel, NOT an error.
        const pcKey = _platformCancelKey(accountId, platform);
        if (_cancelledPlatformKeys.has(pcKey)) {
          _cancelledPlatformKeys.delete(pcKey);
          return;
        }
        // DEFECT 1C fix: a CANCELLED from a coalesced caller's signal aborting
        // must NOT stop the batch unless the batch's OWN runSignal is also aborted
        // (or _activeRuns cancelled flag is set). Without this check, a cross-caller
        // cancel falsely poisons wasCancelled and halts remaining platforms.
        if (e.code === 'CANCELLED' && (runSignal.aborted || _activeRuns.get(runId)?.cancelled)) {
          wasCancelled = true;
          return;
        }
        hadErrors = true;
        errors[platform] = e.message;
        emitEvent('scrape:progress', {
          accountId, platform, message: `ERROR: ${e.message}`, error: true, runId
        });
      }
    };

    await _runPlatformEntriesConcurrently(platformEntries, runOne, shouldStop);

    const finalStatus = wasCancelled ? STATUS.cancelled : hadErrors ? STATUS.failed : STATUS.success;
    mirrorFinishRun({ id: runId, status: finalStatus, finishedAt: new Date().toISOString(), durationMs: Date.now() - runStartTime });
    _broadcastActivityUpdate('finish', runId);
    // Bug 6.6 — fire-and-forget auto-sync to Google Sheets when configured.
    // We pass the specific artist so each run upserts only its own rows,
    // and we tolerate any sync failure (logged inside the sync module) so
    // a spreadsheet outage never poisons the scrape result.
    if (finalStatus === STATUS.success) {
      _autoSyncSheets(accountId).catch((err) => {
        log.warn(`[scraper-runner] sheets auto-sync skipped: ${err.message}`);
      });
    }
    return { results, errors, cancelled: wasCancelled, status: finalStatus, runId };
  } finally {
    _activeRuns.delete(runId);
  }
}

function _autoSyncSheets(accountId) {
  const settings = store.loadSettings();
  if (!settings.sheetsAutoSyncEnabled) return Promise.resolve();
  const jsonPath = settings.sheetsServiceAccountJsonPath;
  const spreadsheetId = settings.sheetsSpreadsheetId;
  if (!jsonPath || !spreadsheetId) return Promise.resolve();
  const { runSheetsSync } = require('./sheets-sync');
  const { recordSheetsSync } = require('./sheets-sync-state');
  // Record the outcome durably so an auto-sync failure (a hard throw OR a
  // partial per-tab failure inside `results`) is surfaced to the UI instead of
  // being swallowed. A clean run records success, clearing any prior failure.
  return runSheetsSync({ accountId, serviceAccountJsonPath: jsonPath, spreadsheetId })
    .then((results) => { recordSheetsSync({ accountId, results }); return results; })
    .catch((err) => { recordSheetsSync({ accountId, error: err }); throw err; });
}

async function runAllAccounts(emit, _parentSignal = null) {
  const emitEvent = _normalizeEmit(emit, 'runAllAccounts');
  const { accounts } = store.loadAccounts();
  const summary = {};

  const runId = _newRunId();
  const runStartTime = Date.now();
  const runAc = new AbortController();
  const runSignal = _parentSignal
    ? AbortSignal.any([_parentSignal, runAc.signal])
    : runAc.signal;
  // LEDGER BEFORE REGISTRY — see runAllScrapers for the full rationale: the hard
  // E_RUN_LEDGER_UNAVAILABLE throw must not escape past _activeRuns.set().
  mirrorInsertRun({ id: runId, accountId: null, platformKey: null, basePlatform: null, runType: RUN_TYPE.bulk, startedAt: new Date().toISOString(), meta: { scope: 'all-accounts' } });
  _activeRuns.set(runId, { cancelled: false, ac: runAc, accountId: null });
  _broadcastActivityUpdate('start', runId);

  let hadErrors = false;
  let wasCancelled = false;

  try {
    for (const account of accounts) {
      if (_activeRuns.get(runId)?.cancelled) { wasCancelled = true; break; }
      try {
        const result = await runAllScrapers(account.id, emitEvent, runSignal, runId);
        summary[account.id] = { name: account.name, ...result };
        if (Object.keys(result.errors || {}).length > 0) hadErrors = true;
      } catch (e) {
        // DEFECT 1C fix (all-accounts): only stop when the batch's OWN runSignal
        // is aborted, not when a coalesced caller's signal fired.
        if (e.code === 'CANCELLED' && (runSignal.aborted || _activeRuns.get(runId)?.cancelled)) {
          wasCancelled = true;
          break;
        }
        hadErrors = true;
        summary[account.id] = { name: account.name, results: {}, errors: { _fatal: e.message } };
      }
    }

    const finalStatus = wasCancelled ? STATUS.cancelled : hadErrors ? STATUS.failed : STATUS.success;
    mirrorFinishRun({ id: runId, status: finalStatus, finishedAt: new Date().toISOString(), durationMs: Date.now() - runStartTime });
    _broadcastActivityUpdate('finish', runId);
    return summary;
  } finally {
    _activeRuns.delete(runId);
  }
}

// Per-account scheduled-scrape selection.
//
// Source of truth is `settings.autoScrapePerArtist[accountId]` (populated by the
// artist drawer "Include in scheduled scrapes" toggle). Default is opt-out: an
// artist is included unless the user explicitly sets false. `account.autoScrape`
// is a legacy shape still honored for older stores, but if it exists with an
// explicit `enabled: false` we respect that too.
//
// Platforms for scheduled runs are every currently-enabled key on the account
// (base + compound). We no longer read a frozen `autoScrape.platforms` array —
// it drifted out of sync with the drawer state and skipped compound accounts
// that were added after scheduling was first configured.
function getAutoScrapeConfig(account, settings) {
  // 1.8.4: the inclusion rule lives in electron/shared/sweep-plan.js so Status
  // reports exactly the artists this loop sweeps (unchanged behaviour).
  const plan = require('./shared/sweep-plan');
  const includedByUser = plan.artistIncluded(account, settings);
  // Round 5: the same eligible list Status and the owed plan use — a platform
  // the guard dropped for good (twitter) is never attempted, so it can no
  // longer turn every healthy sweep into a failed run.
  const platforms = plan.eligiblePlatforms(account);
  return { enabled: includedByUser, platforms };
}

// 1.8.4 (owner ruling 2026-11-20, collector mode) — ONE SCHEDULED SWEEP AT A
// TIME, ONE ARTIST AT A TIME. The developer used to sequence the artists by
// hand so two Instagram sessions were never open at once; this keeps that as
// an invariant in code:
//   · a second scheduled sweep (the timer and "Run sweep now" share this entry)
//     is refused with E_SWEEP_BUSY while one is in flight, before any run row;
//   · within a sweep, every platform of one artist is awaited before the next
//     artist starts (`_scheduledArtistInFlight` asserts it), and same-base
//     platforms (instagram, instagram_2) run one after another through
//     _runPlatformEntriesConcurrently's per-base groups and withSharedSession.
//   opts.skipAccountIds  artists already collected for this schedule period
//                        (electron/shared/sweep-plan.js) — skipped, not re-swept
//   opts.onArtistDone    (accountId, entry) after each artist, so main can record
//                        progress before the next artist starts
//   opts.skipPlatforms   { accountId: [platformKey] } already successful this
//                        schedule period — never swept twice in one period
//   opts.beforeArtist    (accountId) → true to sweep the next artist; false or a
//                        throw stops the sweep (the rest are `skipped: 'gate_closed'`)
let _scheduledSweepInFlight = false;
let _scheduledArtistInFlight = null;

function isScheduledSweepRunning() { return _scheduledSweepInFlight; }

/** opts.beforeArtist(accountId) → true to go on; anything else, or a throw, stops. */
function _gateOpen(fn, accountId) {
  try { return fn(accountId) === true; } catch (_) { return false; }
}

async function runScheduledScrapes(emit, _parentSignal = null, opts = {}) {
  const emitEvent = _normalizeEmit(emit, 'runScheduledScrapes');
  if (_scheduledSweepInFlight) {
    const err = new Error('A scheduled sweep is already running. Wait for it to finish.');
    err.code = 'E_SWEEP_BUSY';
    throw err;
  }
  _scheduledSweepInFlight = true;
  try {
    return await _runScheduledScrapesOnce(emitEvent, _parentSignal, opts);
  } finally {
    _scheduledSweepInFlight = false;
    _scheduledArtistInFlight = null;
  }
}

async function _runScheduledScrapesOnce(emitEvent, _parentSignal, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const skip = new Set(Array.isArray(o.skipAccountIds) ? o.skipAccountIds.filter((x) => typeof x === 'string') : []);
  const onArtistDone = typeof o.onArtistDone === 'function' ? o.onArtistDone : null;
  const skipPlatforms = o.skipPlatforms && typeof o.skipPlatforms === 'object' ? o.skipPlatforms : {};
  const beforeArtist = typeof o.beforeArtist === 'function' ? o.beforeArtist : null;
  let gateClosed = false;
  const { accounts } = store.loadAccounts();
  const settings = store.loadSettings();
  const summary = {};

  const runId = _newRunId();
  const runStartTime = Date.now();
  const runAc = new AbortController();
  const runSignal = _parentSignal
    ? AbortSignal.any([_parentSignal, runAc.signal])
    : runAc.signal;
  // LEDGER BEFORE REGISTRY — see runAllScrapers for the full rationale: the hard
  // E_RUN_LEDGER_UNAVAILABLE throw must not escape past _activeRuns.set().
  mirrorInsertRun({ id: runId, accountId: null, platformKey: null, basePlatform: null, runType: RUN_TYPE.scheduled, startedAt: new Date().toISOString(), meta: {} });
  _activeRuns.set(runId, { cancelled: false, ac: runAc, accountId: null });
  _broadcastActivityUpdate('start', runId);

  let hadErrors = false;
  let wasCancelled = false;

  try {
    for (const account of accounts) {
      if (_activeRuns.get(runId)?.cancelled) { wasCancelled = true; break; }
      const config = getAutoScrapeConfig(account, settings);
      if (!config.enabled) continue;
      if (skip.has(account.id)) {
        // Already collected for this schedule period: a retry never sweeps it twice.
        summary[account.id] = { name: account.name, results: {}, errors: {}, skipped: 'done_this_period' };
        continue;
      }
      // 1.8.4: main re-checks its gates (still the team's writer?) before each
      // artist; a closed gate, or a check that throws, stops the sweep here and
      // the artists left are reported as not swept. Subtracts only.
      if (gateClosed || (beforeArtist && !_gateOpen(beforeArtist, account.id))) {
        gateClosed = true;
        summary[account.id] = { name: account.name, results: {}, errors: {}, skipped: 'gate_closed' };
        continue;
      }
      if (_scheduledArtistInFlight !== null) {
        // Unreachable by construction (the loop awaits each artist); kept as the
        // invariant's tripwire so a future refactor cannot overlap two artists.
        throw Object.assign(new Error('Scheduled sweep invariant: two artists at once'), { code: 'E_SWEEP_OVERLAP' });
      }
      _scheduledArtistInFlight = account.id;

      const results = {};
      const errors = {};
      // Round 4: when each platform finished, so main records every platform's
      // success at its own time (an artist can straddle a period start).
      const okAt = {};
      // Iteration 13 (deep audit, concurrency): track cancellation that
      // occurs DURING this artist's inner loop separately from the
      // outer-loop `wasCancelled`. Cancellation breaks the inner loop
      // without populating `errors`, so the auto-sync gate below MUST
      // also consider mid-artist cancellation — otherwise a user cancel
      // partway through an artist's platforms would still push partial
      // data to Google Sheets.
      let artistCancelled = false;

      // Require at least one non-enabled string field (username/pageId/url) so
      // we don't scrape an empty-shell platform row. Compound keys flow through
      // here unchanged — they live alongside the base in account.platforms.
      const alreadyOk = Array.isArray(skipPlatforms[account.id]) ? skipPlatforms[account.id] : [];
      const validPlatforms = sortPlatformsForExecution(config.platforms).filter(platform => {
        const pc = account.platforms[platform];
        if (!pc || !pc.enabled) return false;
        if (alreadyOk.includes(platform)) return false; // 1.8.4: collected this period
        return Object.entries(pc).some(([k, val]) => k !== 'enabled' && typeof val === 'string' && val.trim());
      });

      const platformEntries = validPlatforms.map(platform => [platform, account.platforms[platform]]);
      const shouldStop = () => {
        if (_activeRuns.get(runId)?.cancelled) {
          wasCancelled = true;
          artistCancelled = true;
        }
        return wasCancelled || artistCancelled;
      };
      const runOne = async (platform) => {
        if (shouldStop()) return;
        try {
          results[platform] = await runScraper(account.id, platform, emitEvent, { runType: RUN_TYPE.scheduled, parentRunId: runId }, runSignal);
          okAt[platform] = Date.now();
        } catch (e) {
          // Per-platform cancel for THIS platform mid-scheduled-run: skip it
          // cleanly (consume intent once) so the artist's other platforms still
          // run and the auto-sync gate below is not falsely poisoned.
          const pcKey = _platformCancelKey(account.id, platform);
          if (_cancelledPlatformKeys.has(pcKey)) {
            _cancelledPlatformKeys.delete(pcKey);
            return;
          }
          // DEFECT 1C fix (scheduled): only stop the batch when the batch's OWN
          // runSignal is aborted, not when a coalesced caller's signal fired.
          if (e.code === 'CANCELLED' && (runSignal.aborted || _activeRuns.get(runId)?.cancelled)) {
            wasCancelled = true;
            artistCancelled = true;
            return;
          }
          hadErrors = true;
          errors[platform] = e.message;
          emitEvent('scrape:progress', {
            accountId: account.id, platform, message: `ERROR: ${e.message}`, error: true, runId
          });
        }
      };

      try {
        await _runPlatformEntriesConcurrently(platformEntries, runOne, shouldStop);
      } finally {
        _scheduledArtistInFlight = null;
      }

      summary[account.id] = { name: account.name, results, errors, okAt, ...(artistCancelled ? { cancelled: true } : {}) };
      if (Object.keys(errors).length > 0) hadErrors = true;
      if (onArtistDone && !artistCancelled) {
        try { onArtistDone(account.id, summary[account.id]); } catch (err) {
          log.warn(`[scraper-runner] scheduled sweep progress record failed for ${account.id}: ${err && err.message}`);
        }
      }

      // 3.2.0 (Gemini B.3): the scheduled-scrape loop previously dropped
      // the sheets auto-sync that runAllScrapers already does after a
      // successful bulk run. Without this, an artist-by-artist scheduled
      // run silently fell out of sync with the shared spreadsheet. Mirror
      // the runAllScrapers behavior here, per-artist, so any successful
      // platform completion still produces a sheet upsert.
      //
      // Iteration 13: gate on `artistCancelled` too — otherwise a cancel
      // partway through this artist (which leaves `errors` empty) still
      // fires the auto-sync on partial data.
      if (!artistCancelled && Object.keys(errors).length === 0) {
        _autoSyncSheets(account.id).catch((err) => {
          log.warn(`[scraper-runner] scheduled sheets auto-sync skipped for ${account.id}: ${err.message}`);
        });
      }
    }

    const finalStatus = wasCancelled ? STATUS.cancelled : hadErrors ? STATUS.failed : STATUS.success;
    mirrorFinishRun({ id: runId, status: finalStatus, finishedAt: new Date().toISOString(), durationMs: Date.now() - runStartTime });
    _broadcastActivityUpdate('finish', runId);
    return summary;
  } finally {
    _activeRuns.delete(runId);
  }
}

// Let the scrape-gate cancel in-flight scrapes when a destructive mutation
// (removeAccount / per-platform purge / importWorkspace) needs to quiesce.
// null accountId = cancel everything (workspace import).
// cancelAllScrapes and cancelScrapesForAccount are plain function declarations
// and are accessible here despite being defined above in the file.
scrapeGate.setCanceller((accountId) => {
  if (accountId == null) cancelAllScrapes();
  else cancelScrapesForAccount(accountId);
});

// release-18: read-only — is any run or scrape in flight? (File › Close
// Window asks before closing the last window, which cancels them all.)
function hasActiveScrapes() {
  return _activeRuns.size > 0 || _activeScrapes.size > 0;
}

module.exports = {
  runScraper,
  runAllScrapers,
  runAllAccounts,
  runScheduledScrapes,
  isScheduledSweepRunning,
  cancelAllScrapes,
  hasActiveScrapes,
  cancelScrapesForAccount,
  cancelScrapesForPlatform,
  withSharedSession,
  // U5: call sites build the runners' event sink from their own window.
  makeWindowEmitter,
  ALLOWED_PLATFORMS,
  // exported for unit tests; not part of the public scraper API
  __test: {
    _coalesceMaxPostsKey,
    _runUnderServiceLeaseOrSkip,
    _scrapeLaunchKey,
    _clampMaxPosts,
    _recordSocialFreshness,
    _callerAbortPromise,
    _normalizeEmit,
    // Exposed so the browser-base concurrency cap can be proven behaviourally
    // (drive it with more browser bases than the cap and measure peak
    // concurrency) instead of by asserting on the constant's literal value.
    _runPlatformEntriesConcurrently,
  },
};
