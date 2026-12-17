'use strict';

// electron/team/diag-bundle.js
//
// In-app port of the external `sa-diag.command` shape (docs/v5-redesign/
// ARCHAEOLOGY.md ledger A14 / DESIGN-SPEC.md §4.9): a standalone bash+sqlite3
// script found in a transfer folder during archaeology, NOT previously built
// in electron/**. This module is the first in-app implementation of that
// bundle shape — headline counts, latest-followers table, filtered log tail,
// version info — generated from the live DB/log rather than shelling out.
//
// READ-ONLY v1 LAW (see also electron/ipc-contract.js TEAM.DIAG_* doc-
// comments): buildDiagBundle() only ever SELECTs. It never mutates the DB,
// never touches settings, and never executes anything on behalf of a caller.
// A "request diag bundle" round-trip (when the remote transport lands) can
// only ever cause the PEER to run this exact function locally and upload the
// result — never a remote settings write, never remote code execution.
//
// NO SECRETS: this bundle is designed to be safe to display in an admin UI
// and (eventually) upload to the relay as an encrypted blob. It must never
// include tokens, passwords, DEKs, or private keys. The log tail is filtered
// to team|mesh|sync|relay|error lines specifically so unrelated log noise
// (which could theoretically include a scraper's captured page content)
// doesn't ride along; electron-log's redact hook (electron/shared/log-
// redactor.js) already scrubs secret-shaped values from every line BEFORE it
// hits the file transport, so the on-disk log this reads from is already
// redacted — this module does not need to (and does not) re-implement that
// scrubbing, but callers/tests should still assert no secret-shaped pattern
// survives, defense in depth.

const fs = require('fs');
const { nowIso } = require('../v2/db/helpers/timestamps');

const DEFAULT_LOG_TAIL_LINES = 200;
const LOG_FILTER_RE = /\b(team|mesh|sync|relay|error)\b/i;

function _safeCount(db, sql, params = []) {
  try {
    const row = db.prepare(sql).get(...params);
    return row ? Number(Object.values(row)[0]) || 0 : 0;
  } catch (_) {
    return 0;
  }
}

function _tableExists(db, name) {
  try {
    return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(name);
  } catch (_) {
    return false;
  }
}

/**
 * Resolve the on-disk path of the main-process log file via electron-log's
 * file transport. Returns null (never throws) when unavailable — e.g. under
 * plain `node --test`, or a transport that hasn't been configured yet.
 * @param {object} [log] - an electron-log instance (defaults to require('electron-log'))
 */
function _resolveLogFilePath(log) {
  try {
    const instance = log || require('electron-log');
    const file = instance && instance.transports && instance.transports.file
      && typeof instance.transports.file.getFile === 'function'
      && instance.transports.file.getFile();
    return (file && file.path) || null;
  } catch (_) {
    return null;
  }
}

/**
 * Read the last N lines of the log file that match the team|mesh|sync|relay|
 * error filter. Reads the whole file (main.log is capped at 10MB by main.js's
 * rotation config) and filters/tails in memory — simplest correct approach for
 * a bounded file; never throws.
 * @param {string|null} logPath
 * @param {number} lineCount
 */
function _readFilteredLogTail(logPath, lineCount) {
  if (!logPath) return [];
  let raw = '';
  try {
    raw = fs.readFileSync(logPath, 'utf8');
  } catch (_) {
    return [];
  }
  const filtered = raw.split(/\r?\n/).filter((line) => line && LOG_FILTER_RE.test(line));
  return filtered.slice(-Math.max(0, lineCount));
}

/**
 * Headline DB counts for the summary block. Every query is READ-ONLY and
 * individually try/catch'd (via _safeCount) so a DB that predates a given
 * table (e.g. no mesh tables yet, single-user mode) still yields a bundle
 * instead of throwing.
 */
function _headlineCounts(db) {
  const counts = {
    accounts: _safeCount(db, 'SELECT COUNT(*) AS n FROM accounts'),
    accountPlatforms: _safeCount(db, 'SELECT COUNT(*) AS n FROM account_platforms'),
    dailySnapshots: _safeCount(db, 'SELECT COUNT(*) AS n FROM daily_snapshots'),
    posts: _tableExists(db, 'posts') ? _safeCount(db, 'SELECT COUNT(*) AS n FROM posts') : 0,
  };
  if (_tableExists(db, 'releases')) counts.releases = _safeCount(db, 'SELECT COUNT(*) AS n FROM releases');
  if (_tableExists(db, 'sync_peers')) {
    counts.meshPeers = _safeCount(db, 'SELECT COUNT(*) AS n FROM sync_peers');
    counts.meshPeersActive = _safeCount(
      db,
      "SELECT COUNT(*) AS n FROM sync_peers WHERE revoked_at IS NULL AND is_current_member = 1"
    );
  } else {
    counts.meshPeers = 0;
    counts.meshPeersActive = 0;
  }
  if (_tableExists(db, 'sync_oplog')) counts.meshOplogRows = _safeCount(db, 'SELECT COUNT(*) AS n FROM sync_oplog');
  if (_tableExists(db, 'org_members')) counts.orgMembers = _safeCount(db, 'SELECT COUNT(*) AS n FROM org_members');
  return counts;
}

/**
 * Latest followers per (account, platform) — a fixed-width table, newest
 * daily_snapshots row per (account_id, platform_key) by scraped_at.
 */
function _latestFollowersTable(db) {
  if (!_tableExists(db, 'daily_snapshots') || !_tableExists(db, 'accounts')) return [];
  let rows = [];
  try {
    rows = db.prepare(`
      SELECT a.name AS account_name,
             s.platform_key AS platform_key,
             s.followers AS followers,
             s.scraped_at AS scraped_at
      FROM daily_snapshots s
      JOIN accounts a ON a.id = s.account_id
      JOIN (
        SELECT account_id, platform_key, MAX(scraped_at) AS max_scraped_at
        FROM daily_snapshots
        GROUP BY account_id, platform_key
      ) latest
        ON latest.account_id = s.account_id
       AND latest.platform_key = s.platform_key
       AND latest.max_scraped_at = s.scraped_at
      ORDER BY a.name ASC, s.platform_key ASC
    `).all();
  } catch (_) {
    return [];
  }
  return rows.map((r) => ({
    accountName: r.account_name,
    platformKey: r.platform_key,
    followers: r.followers == null ? null : Number(r.followers),
    scrapedAt: r.scraped_at,
  }));
}

function _schemaMigrationsTail(db, n = 10) {
  if (!_tableExists(db, 'schema_migrations')) return [];
  try {
    return db.prepare('SELECT name, applied_at FROM schema_migrations ORDER BY id DESC LIMIT ?').all(n)
      .map((r) => ({ name: r.name, appliedAt: r.applied_at }))
      .reverse();
  } catch (_) {
    return [];
  }
}

function _selfPeerId(db) {
  try {
    const row = db.prepare("SELECT peer_id FROM sync_local_identity WHERE id = 'self'").get();
    return row ? row.peer_id : null;
  } catch (_) {
    return null;
  }
}

function _padRight(str, width) {
  const s = String(str == null ? '' : str);
  return s.length >= width ? s : s + ' '.repeat(width - s.length);
}

/**
 * Render the '=== Fanmetrics diagnostics ===' shaped summary text
 * (A14 shape): a header block, a '--- headline counts ---' key=value block,
 * a '--- latest followers per account+platform ---' fixed-width table, and a
 * '--- schema migrations (tail) ---' block.
 */
function _renderSummaryText({ generatedAt, appVersion, peerId, counts, followersRows, migrationsTail }) {
  const lines = [];
  lines.push('=== Fanmetrics diagnostics ===');
  lines.push(`generated_at=${generatedAt}`);
  lines.push(`app_version=${appVersion || 'unknown'}`);
  lines.push(`peer_id=${peerId || 'unpaired'}`);
  lines.push('');
  lines.push('--- headline counts ---');
  for (const [key, value] of Object.entries(counts)) {
    lines.push(`${key}=${value}`);
  }
  lines.push('');
  lines.push('--- latest followers per account+platform ---');
  if (followersRows.length === 0) {
    lines.push('(none)');
  } else {
    const nameW = Math.max(12, ...followersRows.map((r) => String(r.accountName || '').length));
    const platW = Math.max(12, ...followersRows.map((r) => String(r.platformKey || '').length));
    lines.push(`${_padRight('account', nameW)}  ${_padRight('platform', platW)}  ${_padRight('followers', 10)}  scraped_at`);
    for (const r of followersRows) {
      lines.push(
        `${_padRight(r.accountName, nameW)}  ${_padRight(r.platformKey, platW)}  ${_padRight(r.followers == null ? '?' : r.followers, 10)}  ${r.scrapedAt || ''}`
      );
    }
  }
  lines.push('');
  lines.push('--- schema migrations (tail) ---');
  if (migrationsTail.length === 0) {
    lines.push('(none)');
  } else {
    for (const m of migrationsTail) lines.push(`${m.name}\t${m.appliedAt}`);
  }
  return lines.join('\n');
}

/**
 * buildDiagBundle(db, opts) → DiagBundle
 *
 * READ-ONLY. Composes the in-app port of the sa-diag.command shape.
 *
 * @param {object} db - an open v2 SQLite connection (getDbSafe()/getDb())
 * @param {object} [opts]
 * @param {number} [opts.logTailLines=200]
 * @param {string}  [opts.appVersion] - injected (e.g. app.getVersion()); avoids
 *   an electron dependency in this module for testability.
 * @param {object}  [opts.log] - injected electron-log instance (testability)
 * @returns {{ summaryText: string, logTail: string[], generatedAt: string, peerId: string|null }}
 */
function buildDiagBundle(db, opts = {}) {
  const {
    logTailLines = DEFAULT_LOG_TAIL_LINES,
    appVersion = null,
    log = null,
  } = opts || {};

  const generatedAt = nowIso();
  if (!db) {
    return {
      summaryText: _renderSummaryText({
        generatedAt,
        appVersion,
        peerId: null,
        counts: {},
        followersRows: [],
        migrationsTail: [],
      }),
      logTail: [],
      generatedAt,
      peerId: null,
    };
  }

  const peerId = _selfPeerId(db);
  const counts = _headlineCounts(db);
  const followersRows = _latestFollowersTable(db);
  const migrationsTail = _schemaMigrationsTail(db);
  const summaryText = _renderSummaryText({ generatedAt, appVersion, peerId, counts, followersRows, migrationsTail });

  const logPath = _resolveLogFilePath(log);
  const logTail = _readFilteredLogTail(logPath, logTailLines);

  return { summaryText, logTail, generatedAt, peerId };
}

module.exports = { buildDiagBundle, _renderSummaryText, _readFilteredLogTail, _resolveLogFilePath };
