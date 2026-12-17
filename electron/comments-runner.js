// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

const { app } = require('electron');
const { v4: uuidv4 } = require('uuid');
const store = require('./store');
const { CHANNELS } = require('./ipc-contract');
const { mirrorInsertRun, mirrorFinishRun, mirrorInsertRawResult, RUN_TYPE, STATUS } = require('./v2/ingest/scrape-runs-mirror');
const tosGuard = require('./tos-guard');
const { internalTierAllows } = require('./internal-tier');
const { BROWSER_SESSION_BASES } = require('./shared/platform-constants');

// Comment scrapes that drive a logged-in browser session (app-driven
// navigation). These are the ONLY paths gated below; the passive `else`
// fallback that reads already-captured top_comments is NOT one of them.
// DEEP-034: the browser-driven base set is shared with scraper-runner/validate.
const BROWSER_DRIVEN_COMMENT_PLATFORMS = BROWSER_SESSION_BASES;

function _buildCommentCache(cached) {
  if (!cached || !Array.isArray(cached.posts) || !cached.scraped_at) return null;
  const posts = new Map();
  for (const p of cached.posts) {
    const key = String(p.shortcode || p.id || '');
    if (key) posts.set(key, p);
  }
  if (posts.size === 0) return null;
  return { scrapedAt: cached.scraped_at, posts };
}

function _loadCommentCache(accountId, platform) {
  if (typeof store.loadCommentData !== 'function') return null;
  try {
    return _buildCommentCache(store.loadCommentData(accountId, platform));
  } catch (_) {
    return null;
  }
}

// Shared with scraper-runner — one implementation, bound to the local name this
// module's call sites already use (electron/shared/activity-broadcast.js).
const { broadcastActivityUpdate: _broadcastActivityUpdate } = require('./shared/activity-broadcast');

// --- Injected event sink (U5 — runner decoupling) ----------------------------
//
// runCommentsScrape used to take a positional `mainWindow` BrowserWindow and
// call `win.webContents.send(...)` inline. It now takes an injected
//
//     emit(channel: string, payload: object) => void
//
// sink, exactly like scraper-runner (which is this module's only in-app
// caller and simply forwards its own already-normalized sink through).
//
// This normalizer is deliberately a LOCAL copy rather than an import from
// scraper-runner: scraper-runner lazily requires this module inside the
// comments chase, so importing back would make the pair circular. It is eight
// lines and the contract is fixed.
//
//   null / undefined -> no-op sink (the old "no window" case)
//   function         -> used as-is
//   anything else    -> hard TypeError, because an unconverted call site still
//                       passing a BrowserWindow must fail loudly rather than
//                       silently drop every comment-progress event.
const NOOP_EMIT = () => {};

function _normalizeEmit(emit, where) {
  if (emit == null) return NOOP_EMIT;
  if (typeof emit === 'function') return emit;
  const err = new TypeError(
    `[comments-runner] ${where}: expected emit(channel, payload) or null, received ` +
    `${Object.prototype.toString.call(emit)} — build the sink with ` +
    `require('./scraper-runner').makeWindowEmitter(win)`
  );
  err.code = 'E_RUNNER_SINK';
  throw err;
}

// Pair-atomic snapshot of the sink.
//
// This module's progress event is an ordered PAIR of channels — the legacy
// COMMENTS.PROGRESS followed by the unified scrape:progress — and at the input
// SHA `fc28863e` both went out behind ONE guard evaluation:
//
//     const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
//     if (!win) return;
//     win.webContents.send(CHANNELS.COMMENTS.PROGRESS, …);
//     win.webContents.send('scrape:progress', …);
//
// So the renderer got both halves of a progress event or neither. A sink that
// re-checks the window per send does NOT preserve that: a window destroyed
// between the two sends delivers the legacy channel and silently drops the
// unified one, leaving the Scrapers row's live status stuck at the previous
// step. `snapshot()` (see makeWindowEmitter in scraper-runner) evaluates the
// guard once and freezes the decision for the whole pair.
//
// Local copy for the same reason as _normalizeEmit above — importing
// scraper-runner from here would close a require cycle. Sinks without a
// `snapshot` method (plain test doubles, NOOP_EMIT) have no guard to freeze
// and are used as-is.
function _snapshotEmit(emit) {
  return typeof emit.snapshot === 'function' ? emit.snapshot() : emit;
}

// Run the comments scrape for (accountId, platform). Returns the result object,
// or null if the platform/config makes the scrape a no-op. Never throws — any
// failure is logged to the run mirror with STATUS.failed and the error is
// returned via { error } so the caller can surface it without aborting a parent
// bulk flow.
async function runCommentsScrape(accountId, platform, emit, options = {}) {
  const emitEvent = _normalizeEmit(emit, 'runCommentsScrape');
  const { accounts } = store.loadAccounts();
  const account = accounts.find(a => a.id === accountId);
  if (!account) throw new Error('Account not found');

  const platformConfig = account.platforms?.[platform];
  if (!platformConfig?.enabled) throw new Error(`${platform} not enabled for this account`);

  const userData = app.getPath('userData');
  const basePlatform = store.getBasePlatform(platform);

  // D2 internal-tier gate (WU-B0d; TRACK-B §1.4 boxed precondition, DECISIONS.md D2).
  //
  // instagram/tiktok/facebook comment scrapes all drive a logged-in browser
  // session (app-initiated navigation) — a deliberate, human-accepted exception
  // to the otherwise-passive internal tier, and the ONLY such exception.
  //
  // CRITICAL: this gate must be INDEPENDENT of tos-guard's BLOCKED/SANCTIONED
  // membership. `assertCollectionAllowed` decides solely on BLOCKED membership and
  // STOPS THROWING the moment a platform leaves BLOCKED_PLATFORMS — so once the
  // TikTok stats connector (WU-B3) moves `tiktok` into SANCTIONED_PLATFORMS, the
  // old gate would silently unblock D2-protected comment scraping in the shippable
  // core. Instead we consult the SEPARATE internal-tier predicate: a
  // browser-driven comment scrape is permitted ONLY when the internal tier is on
  // for this (platform, 'comments') pair, OR the per-process legacy escape hatch
  // (ALLOW_LEGACY_COLLECTION=1) is set so the offline test suite can exercise the
  // dispatch machinery. Otherwise we throw E_TOS_BLOCKED before any run row or
  // browser navigation — even if the platform is now SANCTIONED.
  //
  // The passive `else` fallback (reading already-captured top_comments from cached
  // data) drives no browser and is NOT gated. See electron/internal-tier.js,
  // electron/tos-guard.js and docs/oauth-migration/RESEARCH.md.
  if (BROWSER_DRIVEN_COMMENT_PLATFORMS.has(basePlatform)
      && !internalTierAllows(basePlatform, 'comments')
      && !tosGuard.isLegacyCollectionAllowed()) {
    const err = new Error(
      `Collection for "${basePlatform}" is disabled: comment scraping uses ` +
      `automated browser control that may violate the platform's Terms of ` +
      `Service. It is permitted only inside the internal-only tier, which is off. ` +
      `Use the official API or CSV import instead. ` +
      `(See docs/oauth-migration/RESEARCH.md)`
    );
    err.code = 'E_TOS_BLOCKED';
    err.platform = basePlatform;
    throw err;
  }

  const parentRunId = options.parentRunId || null;
  const maxPosts = Number.isFinite(options.maxPosts) && options.maxPosts > 0 ? options.maxPosts : 20;
  const signal = options.signal || null;

  const commentRunId = `run_${uuidv4()}`;
  const commentRunStart = Date.now();

  // Comment-scrape progress. The legacy COMMENTS.PROGRESS channel stays for any
  // existing listener, but we ALSO emit the unified `scrape:progress` event
  // stamped with this comments run's id so the Scrapers per-row live status can
  // surface "Comments 7/20" (the row matches this run via commentsInFlight, and
  // the renderer keys scrapeSteps by runId === commentRunId). `extra` may carry
  // { step: { phase:'comments', current, total } } from a comment scraper.
  //
  // Channel names, send ORDER (COMMENTS.PROGRESS then scrape:progress) and
  // payload shapes are unchanged from the mainWindow version. The
  // absent/destroyed-window guard now lives inside the injected sink, but it is
  // evaluated ONCE PER PROGRESS EVENT — not once per send — via the pair-scoped
  // snapshot, so the two channels stay atomic exactly as they were at
  // `fc28863e` (both delivered, or neither; never a torn half).
  const sendProgress = (msg, extra = {}) => {
    const emitPair = _snapshotEmit(emitEvent);
    emitPair(CHANNELS.COMMENTS.PROGRESS, { accountId, platform, message: msg });
    emitPair('scrape:progress', {
      accountId, platform, runId: commentRunId, message: msg, ...extra,
    });
  };
  mirrorInsertRun({
    id: commentRunId,
    accountId,
    platformKey: platform,
    basePlatform,
    runType: RUN_TYPE.comments,
    startedAt: new Date().toISOString(),
    meta: { parentRunId },
  });
  _broadcastActivityUpdate('start', commentRunId);

  try {
    let result;

    if (basePlatform === 'instagram') {
      const { scrapeComments } = require('../src/scrapers/instagram-comments');
      let cachedPosts = null;
      try {
        const latestData = store.loadLatestData(accountId);
        const igData = latestData[platform];
        if (igData?.recent_posts) {
          cachedPosts = igData.recent_posts.map(p => ({
            shortcode: p.shortcode,
            caption: p.caption,
            date: p.date,
            type: p.type,
            likes: p.likes,
            views: p.views,
            commentCount: p.comments,
            url: p.url,
          }));
        }
      } catch (_) { /* cache miss is fine */ }
      const commentCache = _loadCommentCache(accountId, platform);
      result = await scrapeComments({ platform: platformConfig, userDataPath: userData, maxPosts, posts: cachedPosts, signal, commentCache }, sendProgress);

      // Symmetric all-zero structural-failure guard (mirrors the TikTok guard below).
      // If 3+ posts have a non-zero declared commentCount but zero comments were
      // fetched, something structural failed (session expiry or selector drift).
      // Refuse to wipe prior good comments by throwing a classified error.
      const igExpectedNonZero = result.posts.filter(p => (p.commentCount || 0) > 0).length;
      const igActualNonZero = result.posts.filter(p => p.comments?.length > 0).length;
      if (igExpectedNonZero >= 3 && igActualNonZero === 0) {
        const guardErr = new Error(
          `Instagram comment scrape returned 0 comments across ${igExpectedNonZero} posts that have ` +
          `non-zero commentCount — likely session expiry or selector drift. Refusing to save.`
        );
        guardErr.code = 'IG_SESSION_OR_SELECTOR_FAILURE';
        guardErr.userMessage =
          'Instagram comments could not be fetched (possible session expiry or layout change). ' +
          'Existing comments were kept — try reconnecting Instagram and retrying.';
        throw guardErr;
      }
    } else if (basePlatform === 'tiktok') {
      const { scrapeComments } = require('../src/scrapers/tiktok-comments');
      // TikTok's profile post-listing endpoint (/api/post/item_list/) now
      // returns 200 + 0 bytes without request signing, so fresh post discovery
      // is unreliable. Pre-load posts from the last successful post-scrape
      // result and pass them in — comment fetching itself still works because
      // the individual video page triggers a signed /api/comment/list/ call
      // when the Comments tab is clicked.
      let cachedPosts = [];
      try {
        const latestData = store.loadLatestData(accountId);
        const ttData = latestData[platform];
        if (ttData?.recent_posts) {
          cachedPosts = ttData.recent_posts.map(p => ({
            id: p.id || '',
            caption: p.caption || '',
            date: p.date || '',
            type: p.type || '',
            likes: p.likes || 0,
            views: p.views || 0,
            comments: p.comments || 0,
            shares: p.shares ?? null,
            saves: p.saves ?? null,
            url: p.url || '',
          }));
        }
      } catch (_e) { /* fall back to live discovery */ }

      const commentCache = _loadCommentCache(accountId, platform);
      result = await scrapeComments(
        { platform: platformConfig, userDataPath: userData, maxPosts, posts: cachedPosts, signal, commentCache },
        sendProgress
      );

      // Refuse to persist a known-bad all-zero snapshot over a possibly good one.
      // If 3+ posts have a non-zero commentCount but zero comments were fetched,
      // something structural failed (auth/signing) — surface it instead of silently saving.
      const expectedNonZero = result.posts.filter(p => p.commentCount > 0).length;
      const actualNonZero = result.posts.filter(p => p.comments?.length > 0).length;
      if (expectedNonZero >= 3 && actualNonZero === 0) {
        const guardErr = new Error(
          `TikTok comment scrape returned 0 comments across ${expectedNonZero} posts that have ` +
          `non-zero commentCount — likely auth/signing failure. Refusing to save.`
        );
        guardErr.code = 'TIKTOK_AUTH_OR_SIGNING';
        guardErr.userMessage =
          'TikTok comments could not be fetched (possible throttling or session issue). ' +
          'Existing comments were kept — retry shortly.';
        throw guardErr;
      }
    } else if (basePlatform === 'facebook') {
      const { scrapeComments } = require('../src/scrapers/facebook-comments');
      // Pre-load post URLs from cached analytics data so the comment scraper
      // doesn't need to re-scrape the profile just to discover posts.
      let cachedPosts = [];
      try {
        const latestData = store.loadLatestData(accountId);
        const fbData = latestData[platform];
        if (fbData?.recent_posts) {
          cachedPosts = fbData.recent_posts.map(p => ({
            id: p.id || '',
            caption: p.caption || '',
            date: p.date || '',
            type: p.type || 'post',
            likes: p.likes || 0,
            comments: p.comments || 0,
            url: p.url || '',
          }));
        }
      } catch (_e) { /* cached data unavailable — scraper will discover posts */ }

      const commentCache = _loadCommentCache(accountId, platform);
      result = await scrapeComments({ platform: platformConfig, userDataPath: userData, maxPosts, posts: cachedPosts, signal, commentCache }, sendProgress);

      // Symmetric all-zero structural-failure guard (mirrors the TikTok guard).
      const fbExpectedNonZero = result.posts.filter(p => (p.commentCount || 0) > 0).length;
      const fbActualNonZero = result.posts.filter(p => p.comments?.length > 0).length;
      if (fbExpectedNonZero >= 3 && fbActualNonZero === 0) {
        const guardErr = new Error(
          `Facebook comment scrape returned 0 comments across ${fbExpectedNonZero} posts that have ` +
          `non-zero commentCount — likely session expiry or selector drift. Refusing to save.`
        );
        guardErr.code = 'FB_SESSION_OR_SELECTOR_FAILURE';
        guardErr.userMessage =
          'Facebook comments could not be fetched (possible session expiry or layout change). ' +
          'Existing comments were kept — try reconnecting Facebook and retrying.';
        throw guardErr;
      }
    } else {
      // Fallback: extract top_comments from already-scraped analytics data so
      // unsupported platforms still surface whatever comments the post scraper
      // captured.
      sendProgress(`Loading cached data for ${platform}...`);
      const latestData = store.loadLatestData(accountId);
      const platformData = latestData[platform];
      if (!platformData || !platformData.recent_posts) {
        throw new Error(`No scraped data for ${platform}. Run a regular scrape first.`);
      }
      const posts = platformData.recent_posts.map(p => ({
        shortcode: p.id,
        caption: p.caption || p.title || '',
        date: p.date,
        type: p.type || 'post',
        likes: p.likes || 0,
        commentCount: p.comments || 0,
        url: p.url || '',
        comments: (p.top_comments || []).map(c => ({
          id: '',
          user: c.user || '',
          text: c.text || '',
          likes: c.likes || 0,
          date: p.date || '',
          replies: 0,
        })),
      }));
      const totalComments = posts.reduce((sum, p) => sum + p.comments.length, 0);
      sendProgress(`Extracted ${totalComments} comments from ${posts.length} cached posts.`);
      result = {
        platform,
        username: platformConfig.username || platformConfig.channelId || platformConfig.artistId || '',
        postCount: posts.length,
        totalComments,
        posts,
        scraped_at: new Date().toISOString(),
      };
    }

    mirrorInsertRawResult({
      runId: commentRunId,
      accountId,
      platformKey: platform,
      basePlatform,
      rawJson: result,
      normalizedJson: result,
      capturedAt: new Date().toISOString(),
    });
    // Phase 3: keep the store's receipt. `saveCommentData` now returns
    // `{ filePath, snapshot }` (comments-store.js), and `snapshot.saved_at` is
    // the instant `mirrorComments` stamped on every `comments.captured_at` row
    // of this capture — the only key that can isolate them for the
    // comments→observations projection in scraper-runner.js.
    //
    // The shape chosen for the hand-off is ADDITIVE and NESTED:
    // `result.commentsSaved = { saved_at }`, rather than spreading `saved_at`
    // onto `result` itself. `result` is the scraper's own payload (it already
    // carries a `scraped_at`), and a bare top-level `saved_at` beside it would
    // invite exactly the two-clock conflation this lane must avoid. Nesting
    // names the receipt for what it is and cannot collide with a scraper field.
    // A tombstoned account makes `saveCommentData` return null; `result` is
    // then returned unchanged and the projection no-ops.
    const commentsReceipt = await store.saveCommentData(accountId, platform, result);
    if (commentsReceipt && commentsReceipt.snapshot && commentsReceipt.snapshot.saved_at) {
      result.commentsSaved = { saved_at: commentsReceipt.snapshot.saved_at };
    }
    mirrorFinishRun({
      id: commentRunId,
      status: STATUS.success,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - commentRunStart,
    });
    _broadcastActivityUpdate('finish', commentRunId);
    return result;
  } catch (e) {
    const isCancelled = e && (e.code === 'CANCELLED' || e.name === 'AbortError' || (signal && signal.aborted));
    // Prefer a classified userMessage over raw error text so the renderer
    // doesn't display Python tracebacks / yt-dlp output / unhandled stderr.
    const finishMessage = isCancelled
      ? 'cancelled'
      : (e && (e.userMessage || e.message)) || 'unknown error';
    mirrorFinishRun({
      id: commentRunId,
      status: isCancelled ? STATUS.cancelled : STATUS.failed,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - commentRunStart,
      errorMessage: finishMessage,
    });
    _broadcastActivityUpdate('finish', commentRunId);
    // Re-throw the original error untouched so callers can branch on
    // e.code / e.userMessage. Don't wrap or replace.
    throw e;
  }
}

module.exports = { runCommentsScrape };
