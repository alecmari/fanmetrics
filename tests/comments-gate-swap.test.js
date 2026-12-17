'use strict';

// WU-B0d — TikTok-comments gate swap (D2 hard precondition).
// TRACK-B §1.4 (boxed precondition), DECISIONS.md D2, INDEX.md WU-B0d.
//
// comments-runner.js used to gate browser-driven comment scrapes with
// tosGuard.assertCollectionAllowed(basePlatform, 'comments'), which decides
// SOLELY on BLOCKED_PLATFORMS membership and STOPS THROWING the moment a platform
// leaves that set. So once the TikTok stats connector (WU-B3) moves `tiktok` into
// SANCTIONED_PLATFORMS, the old gate would silently unblock D2-protected comment
// scraping in the shippable core.
//
// The swap makes the gate consult the SEPARATE internal-tier predicate, which is
// independent of BLOCKED/SANCTIONED membership. This test proves the runner now:
//   1. throws E_TOS_BLOCKED for a tiktok comment scrape when tiktok is SANCTIONED,
//      the tier is OFF, and ALLOW_LEGACY_COLLECTION is unset — BEFORE any browser/
//      network/scraper work (the scraper stub records whether it was invoked, and
//      the mirror records whether a run row was inserted). This is the gate that
//      later lets `tiktok` enter SANCTIONED safely (the §8 TikTok DONE criterion).
//   2. is NOT blocked by the new gate under the legacy escape hatch (tier OFF +
//      ALLOW_LEGACY_COLLECTION=1) — preserving the 3093 baseline behavior.
//
// No live platform/network/browser. The TikTok comments scraper is stubbed and
// records whether it ran. tos-guard's mutable sets are mutated in-test and
// restored after (no global drift), exactly like internal-tier-gate-composition.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'comments-gate-swap-'));

// Stub electron BEFORE any electron-dependent module loads.
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: {
    app: { getPath: () => TEST_BASE },
    BrowserWindow: { getAllWindows: () => [] },
  },
};

// store stub. saveCommentData / loadLatestData track whether any save/load work
// happened so we can prove the gate throws BEFORE touching them.
const saveCalls = [];
const storePath = path.resolve(__dirname, '..', 'electron', 'store.js');
require.cache[storePath] = {
  id: storePath,
  filename: storePath,
  loaded: true,
  exports: {
    loadAccounts: () => ({
      accounts: [{
        id: 'acc-tt',
        name: 'TT Test',
        platforms: { tiktok: { enabled: true, username: 'someone' } },
      }],
    }),
    getBasePlatform: (p) => String(p || '').replace(/_\d+$/, ''),
    loadLatestData: () => ({ tiktok: { recent_posts: [] } }),
    saveCommentData: async (accountId, platform, result) => {
      saveCalls.push({ accountId, platform, result });
    },
    loadCommentsData: () => null,
  },
};

// TikTok comments scraper stub — records whether it was ever invoked. The gate
// must throw before this runs.
let scraperInvoked = false;
const ttCommentsPath = path.resolve(__dirname, '..', 'src', 'scrapers', 'tiktok-comments.js');
require.cache[ttCommentsPath] = {
  id: ttCommentsPath,
  filename: ttCommentsPath,
  loaded: true,
  exports: {
    scrapeComments: async () => {
      scraperInvoked = true;
      // A trivially-good shape (so the all-zero guard isn't what trips it under
      // the escape-hatch case): one post with one fetched comment.
      return {
        platform: 'tiktok',
        username: 'someone',
        postCount: 1,
        totalComments: 1,
        posts: [{
          shortcode: 'p1', caption: '', date: '', type: 'video',
          likes: 0, commentCount: 1, url: '',
          comments: [{ id: 'c1', user: 'u', text: 't', likes: 0, date: '', replies: 0 }],
        }],
        scraped_at: '2026-04-26T00:00:00.000Z',
      };
    },
  },
};

// Real SQLite mirror so we can assert NO comments run row is inserted when the
// gate throws (the gate throws before mirrorInsertRun).
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'comments-gate-swap.sqlite'));
const { upsertAccount } = require('../electron/v2/write-models/accounts');
upsertAccount({ id: 'acc-tt', name: 'TT Test' });

const tosGuard = require('../electron/tos-guard');
const { runCommentsScrape } = require('../electron/comments-runner');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const TIER_ENV_KEYS = ['SA_INTERNAL_TIER', 'INTERNAL_TIER', 'SA_INTERNAL_TIER_TEST_BUILD'];

// Drive the runner with deterministic env: tier env keys + the legacy toggles
// all forced to a known state, restored after. 3.6 posture: legacy collection
// is allowed BY DEFAULT; exercising the blocked path requires explicitly
// setting SA_DISABLE_LEGACY_COLLECTION=1 (the compliant-posture switch).
function withEnv(overrides, fn) {
  const keys = [...TIER_ENV_KEYS, 'ALLOW_LEGACY_COLLECTION', 'SA_ENABLE_SCRAPERS', 'SA_DISABLE_LEGACY_COLLECTION'];
  const prev = {};
  for (const k of keys) prev[k] = process.env[k];
  for (const k of keys) {
    const v = overrides[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try { return fn(); }
  finally {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  }
}

function commentsRunCount() {
  return getDb().prepare("SELECT COUNT(*) AS n FROM scrape_runs WHERE run_type = 'comments'").get().n;
}

function clearRuns() {
  getDb().prepare('DELETE FROM scrape_runs').run();
}

test('D2 gate swap: tiktok SANCTIONED + tier OFF + no escape hatch → E_TOS_BLOCKED before any browser/network work', async () => {
  clearRuns();
  saveCalls.length = 0;
  scraperInvoked = false;

  // Simulate the FUTURE state where WU-B3 has moved tiktok into SANCTIONED,
  // removing it from BLOCKED — the exact condition under which the OLD gate
  // (assertCollectionAllowed) would NO LONGER throw.
  const wasBlocked = tosGuard.BLOCKED_PLATFORMS.has('tiktok');
  const wasSanctioned = tosGuard.SANCTIONED_PLATFORMS.has('tiktok');
  try {
    tosGuard.BLOCKED_PLATFORMS.delete('tiktok');
    tosGuard.SANCTIONED_PLATFORMS.add('tiktok');

    // Precondition: the OLD gate would pass for a SANCTIONED tiktok.
    assert.doesNotThrow(
      () => tosGuard.assertCollectionAllowed('tiktok', 'comments'),
      'precondition: a SANCTIONED tiktok passes the tos-guard gate'
    );

    let caught;
    await withEnv({ SA_DISABLE_LEGACY_COLLECTION: '1' }, async () => {
      // tier OFF (no SA_INTERNAL_TIER / build stamp) + compliant posture forced
      // (SA_DISABLE_LEGACY_COLLECTION=1 — 3.6 defaults to legacy-allowed).
      try {
        await runCommentsScrape('acc-tt', 'tiktok', null, { parentRunId: null });
      } catch (e) {
        caught = e;
      }
    });

    assert.ok(caught, 'expected runCommentsScrape to reject');
    assert.equal(caught.code, 'E_TOS_BLOCKED', 'must be the ToS-blocked code');
    assert.equal(caught.platform, 'tiktok');
    // The gate fires BEFORE any browser/network/scraper work and before the run row.
    assert.equal(scraperInvoked, false, 'the comment scraper must not be invoked');
    assert.equal(saveCalls.length, 0, 'saveCommentData must not be called');
    assert.equal(commentsRunCount(), 0, 'no comments run row may be inserted');
  } finally {
    if (wasBlocked) tosGuard.BLOCKED_PLATFORMS.add('tiktok');
    else tosGuard.BLOCKED_PLATFORMS.delete('tiktok');
    if (wasSanctioned) tosGuard.SANCTIONED_PLATFORMS.add('tiktok');
    else tosGuard.SANCTIONED_PLATFORMS.delete('tiktok');
  }
  // Post-restore: tos-guard back to the 3.6 baseline (tiktok unblocked, unsanctioned).
  assert.equal(tosGuard.BLOCKED_PLATFORMS.has('tiktok'), false, 'tiktok not in BLOCKED at 3.6 baseline');
  assert.equal(tosGuard.SANCTIONED_PLATFORMS.has('tiktok'), false, 'tiktok not left in SANCTIONED');
});

test('public build: tier OFF + default env → comments blocked (scrapers are opt-in)', async () => {
  clearRuns();
  saveCalls.length = 0;
  scraperInvoked = false;

  let caught;
  await withEnv({}, async () => {
    try {
      await runCommentsScrape('acc-tt', 'tiktok', null, { parentRunId: null });
    } catch (e) {
      caught = e;
    }
  });

  assert.ok(caught, 'gate must block with scrapers off');
  assert.equal(caught.code, 'E_TOS_BLOCKED');
  assert.equal(scraperInvoked, false, 'scraper must not run with scrapers off');
  assert.equal(saveCalls.length, 0, 'nothing saved with scrapers off');
});

test('public build: ALLOW_LEGACY_COLLECTION=1 opt-in → comments NOT blocked', async () => {
  clearRuns();
  saveCalls.length = 0;
  scraperInvoked = false;

  let caught;
  await withEnv({ ALLOW_LEGACY_COLLECTION: '1' }, async () => {
    try {
      await runCommentsScrape('acc-tt', 'tiktok', null, { parentRunId: null });
    } catch (e) {
      caught = e;
    }
  });

  assert.equal(caught, undefined, `gate must not block once opted in (got ${caught && caught.code})`);
  assert.equal(scraperInvoked, true, 'scraper should run once opted in');
  assert.equal(saveCalls.length, 1, 'result should be saved once opted in');
});

test('internal tier ON for tiktok comments → not blocked even with no escape hatch', async () => {
  clearRuns();
  saveCalls.length = 0;
  scraperInvoked = false;

  let caught;
  await withEnv({ SA_INTERNAL_TIER: '1', SA_INTERNAL_TIER_TEST_BUILD: '1', SA_DISABLE_LEGACY_COLLECTION: '1' }, async () => {
    // Compliant posture forced; only the internal-tier permit applies.
    try {
      await runCommentsScrape('acc-tt', 'tiktok', null, { parentRunId: null });
    } catch (e) {
      caught = e;
    }
  });

  assert.equal(caught, undefined, `internal tier permit should allow the D2 comment scrape (got ${caught && caught.code})`);
  assert.equal(scraperInvoked, true, 'scraper should run when the internal tier permits it');
  assert.equal(saveCalls.length, 1, 'result should be saved when the internal tier permits it');
});
