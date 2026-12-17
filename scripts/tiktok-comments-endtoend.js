#!/usr/bin/env node
/**
 * End-to-end TikTok comments: scrape → store → verify visible in SQLite.
 *
 * Stubs electron.app so we can reuse the real store/mirror code paths
 * without launching the Electron shell.
 *
 * Usage: node scripts/tiktok-comments-endtoend.js [platform_key]
 */
const path = require('path');
const os = require('os');
const { openSafeDatabase, assertSafeDatabasePath } = require('./lib/safe-db-open.cjs');

const platformKey = process.argv[2] || 'tiktok_2';
const userData = path.join(os.homedir(), 'Library/Application Support/fanmetrics');
const dbPath = path.join(userData, 'fanmetrics.sqlite');
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(userData, 'playwright-browsers');

// Stub electron.app.getPath before any store code loads.
const Module = require('module');
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
  if (request === 'electron') {
    return require.resolve('./_electron-stub.js', { paths: [__dirname] });
  }
  return originalResolve.call(this, request, parent, ...rest);
};

require('fs').writeFileSync(
  path.join(__dirname, '_electron-stub.js'),
  `module.exports = {
    app: { getPath: (k) => ${JSON.stringify(userData)} },
    BrowserWindow: { getAllWindows: () => [] },
  };\n`
);

// Bootstrap the SQLite DB against the user's actual file (so the mirror writes).
assertSafeDatabasePath(dbPath);
const { bootstrap } = require('../electron/v2/db');
bootstrap(dbPath);

const { saveCommentData, loadCommentData } = require('../electron/store/comments-store');

(async () => {
  const db = openSafeDatabase(dbPath);
  const accountRow = db.prepare(`
    SELECT a.id, a.name FROM accounts a
    JOIN account_platforms ap ON ap.account_id = a.id
    WHERE ap.platform_key = ? AND ap.enabled = 1 LIMIT 1
  `).get(platformKey);
  if (!accountRow) { console.error('No account for', platformKey); process.exit(2); }

  const accounts = JSON.parse(require('fs').readFileSync(path.join(userData, 'accounts.json'), 'utf8'));
  const account = accounts.accounts.find((a) => a.id === accountRow.id);
  const platformCfg = account.platforms[platformKey];

  const postRows = db.prepare(`
    SELECT external_post_id AS id, url, caption, published_at AS date
    FROM posts WHERE account_id = ? AND platform_key = ?
    ORDER BY published_at DESC LIMIT 5
  `).all(accountRow.id, platformKey);

  console.log('Account:', account.name, '| platform:', platformKey, '| username:', platformCfg.username, '| posts:', postRows.length);

  const { scrapeComments } = require('../src/scrapers/tiktok-comments');
  const t0 = Date.now();
  const result = await scrapeComments(
    { platform: platformCfg, userDataPath: userData, maxPosts: 3, posts: postRows.slice(0, 3) },
    (m) => process.stdout.write(`  · ${m}\n`),
  );
  console.log(`[scrape] ${Date.now() - t0}ms, ${result.totalComments} comments`);

  console.log('[save] writing via saveCommentData...');
  // saveCommentData returns { filePath, snapshot } since the Phase 3 receipt change.
  const saveReceipt = await saveCommentData(accountRow.id, platformKey, result);
  console.log('[save] file:', saveReceipt && saveReceipt.filePath);

  // Re-read from disk
  const reread = loadCommentData(accountRow.id, platformKey);
  const rereadCount = (reread.posts || []).reduce((s, p) => s + (p.comments || []).length, 0);
  console.log('[verify-disk] round-trip comment count:', rereadCount);

  // Check SQLite mirror
  const dbNew = openSafeDatabase(dbPath);
  const sqliteCount = dbNew.prepare(`
    SELECT COUNT(*) AS n FROM comments WHERE account_id = ? AND platform_key = ?
  `).get(accountRow.id, platformKey);
  console.log('[verify-sqlite] comments row count for this account/platform:', sqliteCount.n);

  // Sample verification
  const sample = dbNew.prepare(`
    SELECT author_name, LENGTH(text) AS text_len, external_comment_id FROM comments
    WHERE account_id = ? AND platform_key = ? ORDER BY captured_at DESC LIMIT 5
  `).all(accountRow.id, platformKey);
  console.log('[verify-sqlite] sample rows:', JSON.stringify(sample, null, 2));
  dbNew.close();
})().catch((e) => { console.error(e); process.exit(1); });
