// Thin façade over the per-domain store modules in electron/store/*.
// All consumers still `require('./store')` and get the same public API
// that used to live in this single file. Each domain module owns its own
// file I/O, lock usage, and corruption handling.

const settings = require('./store/settings-store');
const accounts = require('./store/accounts-store');
const analytics = require('./store/analytics-store');
const comments = require('./store/comments-store');
const postIndex = require('./store/post-index-store');
const migration = require('./store/shared/migration');
const { getBasePlatform } = require('../src/shared/platforms');

module.exports = {
  // settings
  loadSettings: settings.loadSettings,
  saveSettings: settings.saveSettings,
  savePartialSettings: settings.savePartialSettings,
  loadSettingsRevision: settings.loadSettingsRevision,
  // accounts
  loadAccounts: accounts.loadAccounts,
  saveAccounts: accounts.saveAccounts,
  addAccount: accounts.addAccount,
  removeAccount: accounts.removeAccount,
  updateAccount: accounts.updateAccount,
  getAccountsRevision: accounts.getAccountsRevision,
  isTombstoned: accounts.isTombstoned,
  // analytics
  saveAnalyticsData: analytics.saveAnalyticsData,
  loadLatestData: analytics.loadLatestData,
  loadHistory: analytics.loadHistory,
  // comments
  saveCommentData: comments.saveCommentData,
  loadCommentData: comments.loadCommentData,
  loadAllCommentData: comments.loadAllCommentData,
  // post index
  mergePostsIntoIndex: postIndex.mergePostsIntoIndex,
  loadPostIndex: postIndex.loadPostIndex,
  getPostsByDate: postIndex.getPostsByDate,
  backfillPostIndex: postIndex.backfillPostIndex,
  updatePostInIndex: postIndex.updatePostInIndex,
  compactPostIndex: postIndex.compactPostIndex,
  // platform helper (lives in src/shared/platforms.js, re-exported for compat)
  getBasePlatform,
  // migration / corruption
  peekCorruptWarnings: migration.peekCorruptWarnings,
  drainCorruptWarnings: migration.drainCorruptWarnings,
  acknowledgeCorruptFile: migration.acknowledgeCorruptFile,
};
