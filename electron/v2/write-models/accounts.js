'use strict';

const { getDbSafe } = require('../db/helpers/db-safe');
const { nowIso } = require('../db/helpers/timestamps');
const { jsonStringify } = require('../db/helpers/json');
const { getBasePlatform } = require('../db/helpers/platform');
const { withTransaction } = require('../db/index');

/**
 * Upsert an account row.
 * createdAt/updatedAt are not guaranteed by validate.js so we derive them:
 *   - updatedAt: always use nowIso() for the update
 *   - createdAt on INSERT: nowIso() if not provided; on UPSERT existing: preserved via DO UPDATE SET
 */
function upsertAccount({ id, organizationId = null, name, revision = 0, archivedAt = null, createdAt, updatedAt }) {
  const db = getDbSafe();
  if (!db) return null;
  const now = nowIso();
  const created = createdAt || now;
  const updated = updatedAt || now;
  db.prepare(`
    INSERT INTO accounts (id, organization_id, name, revision, archived_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      organization_id = excluded.organization_id,
      name            = excluded.name,
      revision        = excluded.revision,
      archived_at     = excluded.archived_at,
      updated_at      = excluded.updated_at
  `).run(id, organizationId, name, revision, archivedAt, created, updated);
  return { ok: true, id };
}

/**
 * Soft-archive an account (never hard-delete). Historical child rows
 * (daily_snapshots, posts, post_metric_points, comments) are preserved.
 * account_platforms is cleared because platforms describe a live account
 * and a re-add path re-upserts them.
 */
function archiveAccount({ id, archivedAt }) {
  const db = getDbSafe();
  if (!db) return null;
  const ts = archivedAt || nowIso();
  withTransaction(() => {
    db.prepare(`
      UPDATE accounts SET archived_at = ?, updated_at = ? WHERE id = ?
    `).run(ts, nowIso(), id);
    db.prepare('DELETE FROM account_platforms WHERE account_id = ?').run(id);
  });
  return { ok: true, id };
}

/**
 * Upsert a single account_platforms row.
 * config is any extra per-platform config object (stored as JSON).
 */
function upsertPlatform({ accountId, platformKey, basePlatform, enabled = 1, label = null,
  username = null, pageId = null, externalId = null, profileUrl = null, config = {} }) {
  const db = getDbSafe();
  if (!db) return null;
  const now = nowIso();
  const base = basePlatform || getBasePlatform(platformKey);
  db.prepare(`
    INSERT INTO account_platforms
      (account_id, platform_key, base_platform, enabled, label, username, page_id, external_id, profile_url, config_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, platform_key) DO UPDATE SET
      base_platform = excluded.base_platform,
      enabled       = excluded.enabled,
      label         = excluded.label,
      username      = excluded.username,
      page_id       = excluded.page_id,
      external_id   = excluded.external_id,
      profile_url   = excluded.profile_url,
      config_json   = excluded.config_json,
      updated_at    = excluded.updated_at
  `).run(accountId, platformKey, base, enabled ? 1 : 0, label, username, pageId, externalId, profileUrl,
    jsonStringify(config), now, now);
  return { ok: true };
}

/**
 * Remove account_platforms rows not in keepPlatformKeys (used when accounts.json rewrites
 * the full platform list and a platform has been disabled/deleted).
 */
function deletePlatformsExcept({ accountId, keepPlatformKeys }) {
  const db = getDbSafe();
  if (!db) return null;
  if (!Array.isArray(keepPlatformKeys) || keepPlatformKeys.length === 0) {
    const result = db.prepare('DELETE FROM account_platforms WHERE account_id = ?').run(accountId);
    return { ok: true, removed: result.changes };
  }
  const placeholders = keepPlatformKeys.map(() => '?').join(',');
  const result = db.prepare(
    `DELETE FROM account_platforms WHERE account_id = ? AND platform_key NOT IN (${placeholders})`
  ).run(accountId, ...keepPlatformKeys);
  return { ok: true, removed: result.changes };
}

/**
 * Mirror a full accounts.json data object. Upserts all present accounts + their platforms;
 * soft-archives rows present in SQLite but absent from the incoming list.
 */
function mirrorAccountsData(data) {
  const db = getDbSafe();
  if (!db) return null;
  const { accounts = [] } = data;
  withTransaction(() => {
    const now = nowIso();
    for (const account of accounts) {
      if (!account.id) continue;
      upsertAccount({
        id: account.id,
        name: account.name || '',
        revision: account.revision || data.revision || 0,
        archivedAt: null,
        createdAt: null,
        updatedAt: now,
      });
      const platformKeys = account.platforms ? Object.keys(account.platforms) : [];
      for (const platformKey of platformKeys) {
        const pc = account.platforms[platformKey];
        upsertPlatform({
          accountId: account.id,
          platformKey,
          basePlatform: getBasePlatform(platformKey),
          enabled: pc.enabled !== false ? 1 : 0,
          label: pc.label || null,
          username: pc.username || null,
          pageId: pc.pageId || null,
          externalId: pc.externalId || null,
          profileUrl: pc.url || pc.profileUrl || null,
          config: pc,
        });
      }
      deletePlatformsExcept({ accountId: account.id, keepPlatformKeys: platformKeys });
    }

    // Soft-archive SQLite rows not present in incoming accounts
    if (accounts.length > 0) {
      const presentIds = accounts.map(a => a.id).filter(Boolean);
      const placeholders = presentIds.map(() => '?').join(',');
      db.prepare(
        `UPDATE accounts SET archived_at = ?, updated_at = ? WHERE id NOT IN (${placeholders}) AND archived_at IS NULL`
      ).run(now, now, ...presentIds);
    } else {
      db.prepare(
        'UPDATE accounts SET archived_at = ?, updated_at = ? WHERE archived_at IS NULL'
      ).run(now, now);
    }
  });
  return { ok: true, count: accounts.length };
}

/**
 * Hard-delete ONE platform account and ALL of its history (D11 — the user chose
 * a destructive "Remove account", not a mere un-assign). Used by the Settings →
 * Personas per-account Remove action.
 *
 * Deletes every row keyed to (accountId, platformKey): the account_platforms
 * row, daily_snapshots, posts (and their post_metric_points / comments /
 * creative analyses / visual assets), the raw scrape cache + run log, and the
 * account's G-FB chart hide (chart_hidden_spans, migration 059).
 * ARTIST-LEVEL data (releases / release_metric_points / release_tracks /
 * stream_imports / personas) is keyed to the artist, NOT a platform account,
 * so it is deliberately left intact — "Streaming is always artist-level".
 *
 * Child rows are deleted EXPLICITLY in child→parent order rather than relying
 * on ON DELETE CASCADE, so the purge is correct regardless of the connection's
 * foreign_keys pragma. The whole purge runs in one transaction so a mid-delete
 * crash can never leave half-purged data.
 *
 * This does NOT touch accounts.json — the caller removes the platform from the
 * live account first (which re-mirrors and drops the account_platforms row);
 * this clears the time-series the mirror leaves behind.
 */
function purgePlatformData({ accountId, platformKey }) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !platformKey) return { ok: false, reason: 'missing-args' };
  // Posts owned by this platform account; reused to scope the post-derived
  // child tables before the posts rows themselves are removed.
  const postScope = 'SELECT id FROM posts WHERE account_id = ? AND platform_key = ?';
  const counts = { posts: 0, snapshots: 0, comments: 0, metricPoints: 0, platforms: 0, hiddenSpans: 0 };
  // Audit fix 2026-09-25 (u15 L2): migration 059's chart_hidden_spans is keyed
  // to the exact account (account_id, platform_key). nextCompoundKey reuses the
  // lowest free `_N`, so a hide left behind here would silently apply to the
  // NEXT account added under this key. Guarded: an older database may not
  // have the table yet.
  const hasHiddenSpans = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'chart_hidden_spans'").get();
  // fix16 corrections-r2-1: the corrections ledger (063) overrides cells keyed
  // by the exact (account_id, platform_key, day). Left behind, a correction
  // would apply to the NEXT account added under the reused key and print as
  // its own corrected number (and travel to the reader in the artist
  // edition). The account's readings go, so do its corrections. Guarded: an
  // older database may not have the table yet.
  const hasCorrections = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'corrections'").get();
  counts.corrections = 0;
  withTransaction(() => {
    db.prepare(`DELETE FROM post_visual_assets WHERE post_id IN (${postScope})`).run(accountId, platformKey);
    db.prepare(`DELETE FROM creative_post_analyses WHERE post_id IN (${postScope})`).run(accountId, platformKey);
    db.prepare(`DELETE FROM creative_analysis_jobs WHERE post_id IN (${postScope})`).run(accountId, platformKey);
    counts.metricPoints = db.prepare(`DELETE FROM post_metric_points WHERE post_id IN (${postScope})`).run(accountId, platformKey).changes;
    // optimize-16 w0-11: the owner's per-post decisions on these posts go with
    // them explicitly (ON DELETE CASCADE covers this only while the
    // connection's foreign_keys pragma is ON).
    db.prepare(`DELETE FROM post_group_overrides WHERE post_id IN (${postScope})`).run(accountId, platformKey);
    db.prepare(`DELETE FROM post_release_links WHERE post_id IN (${postScope})`).run(accountId, platformKey);
    counts.comments = db.prepare('DELETE FROM comments WHERE account_id = ? AND platform_key = ?').run(accountId, platformKey).changes;
    counts.posts = db.prepare('DELETE FROM posts WHERE account_id = ? AND platform_key = ?').run(accountId, platformKey).changes;
    counts.snapshots = db.prepare('DELETE FROM daily_snapshots WHERE account_id = ? AND platform_key = ?').run(accountId, platformKey).changes;
    db.prepare('DELETE FROM raw_scrape_results WHERE account_id = ? AND platform_key = ?').run(accountId, platformKey);
    db.prepare('DELETE FROM scrape_runs WHERE account_id = ? AND platform_key = ?').run(accountId, platformKey);
    if (hasHiddenSpans) {
      counts.hiddenSpans = db.prepare('DELETE FROM chart_hidden_spans WHERE account_id = ? AND platform_key = ?').run(accountId, platformKey).changes;
    }
    if (hasCorrections) {
      counts.corrections = db.prepare('DELETE FROM corrections WHERE account_id = ? AND platform_key = ?').run(accountId, platformKey).changes;
    }
    counts.platforms = db.prepare('DELETE FROM account_platforms WHERE account_id = ? AND platform_key = ?').run(accountId, platformKey).changes;
  });
  return { ok: true, ...counts };
}

/**
 * Review F1 (team sync): the rows purgePlatformData deletes, as rollback
 * scopes ({ table, where, params }, parents first), so a leased purge whose
 * publish fails can be undone exactly. Keep in step with purgePlatformData.
 */
function platformDataScope({ accountId, platformKey }) {
  const own = { where: 'WHERE account_id = ? AND platform_key = ?', params: [accountId, platformKey] };
  const postScope = 'WHERE post_id IN (SELECT id FROM posts WHERE account_id = ? AND platform_key = ?)';
  const byPost = (table) => ({ table, where: postScope, params: [accountId, platformKey] });
  return [
    { table: 'account_platforms', ...own },
    { table: 'posts', ...own },
    byPost('post_visual_assets'), byPost('creative_post_analyses'), byPost('creative_analysis_jobs'),
    byPost('post_metric_points'), byPost('post_group_overrides'), byPost('post_release_links'),
    { table: 'comments', ...own },
    { table: 'daily_snapshots', ...own },
    { table: 'raw_scrape_results', ...own },
    { table: 'scrape_runs', ...own },
    { table: 'chart_hidden_spans', ...own },
    { table: 'corrections', ...own },
  ];
}

// ---------------------------------------------------------------------------
// Full-artist removal (optimize-16 w0-11 — honest removal).
//
// THE RULE: removing an artist erases exactly what a hard DELETE of its
// `accounts` row would have cascaded to — every table whose account_id FK is
// `REFERENCES accounts(id) ON DELETE CASCADE` — plus the post/release children
// reached only through posts/releases. The accounts row itself is only
// soft-archived (tombstoned) by the removal flow, so the CASCADE never fires;
// before this unit the purge listed a subset by hand and left goals, journal
// notes, saved questions, pitch rows, audience captures, placements and more
// orphaned with no screen that can reach them. tests/opt-w0-11-removal-purge
// asserts this list covers every CASCADE table in the migrated schema, so a
// future account-scoped table can't silently fall outside the purge.
//
// DELIBERATELY NOT PURGED (no FK to accounts, or SET NULL — they are designed
// to outlive the account): findings / finding_notifications /
// findings_publications (045/046/053 "presentation history must outlive"),
// export_history + health_events (SET NULL audit logs), connection_freshness,
// and every sync_* / subject_tombstones / observations table (crossing
// infrastructure — tombstones must outlive the rows they describe).
//
// Order is child → parent so the purge is correct whatever the connection's
// foreign_keys pragma. Each entry: [countKey, table, where]. `where` is a SQL
// predicate bound with the account id `n` times (`binds`).
// ---------------------------------------------------------------------------
const POST_SCOPE = 'SELECT id FROM posts WHERE account_id = ?';
const RELEASE_SCOPE = 'SELECT id FROM releases WHERE account_id = ?';
const BY_ACCOUNT = { where: 'account_id = ?', binds: 1 };
const BY_POST = { where: `post_id IN (${POST_SCOPE})`, binds: 1 };
const BY_RELEASE = { where: `release_id IN (${RELEASE_SCOPE})`, binds: 1 };
const BY_ACCOUNT_OR_RELEASE = { where: `account_id = ? OR release_id IN (${RELEASE_SCOPE})`, binds: 2 };
const BY_RUN = { where: 'account_id = ? OR run_id IN (SELECT id FROM scrape_runs WHERE account_id = ?)', binds: 2 };
// The fourth element of a plan entry: the table has no schema file and is
// made by its first write (CREATE TABLE IF NOT EXISTS in its write model).
const MADE_ON_FIRST_WRITE = 'made-on-first-write';

const ACCOUNT_PURGE_PLAN = Object.freeze([
  // 1) Post-derived children, then posts.
  ['postVisualAssets',      'post_visual_assets',          BY_POST],
  ['creativePostAnalyses',  'creative_post_analyses',      BY_POST],
  ['creativeAnalysisJobs',  'creative_analysis_jobs',      BY_POST],
  ['metricPoints',          'post_metric_points',          BY_POST],
  ['postGroupOverrides',    'post_group_overrides',        BY_ACCOUNT],
  ['postReleaseLinks',      'post_release_links',          BY_ACCOUNT],
  ['comments',              'comments',                    BY_ACCOUNT],
  ['posts',                 'posts',                       BY_ACCOUNT],
  // 2) Daily readings + scrape cache / run log.
  ['snapshots',             'daily_snapshots',             BY_ACCOUNT],
  ['rawScrapeResults',      'raw_scrape_results',          BY_RUN],
  ['scrapeRuns',            'scrape_runs',                 BY_ACCOUNT],
  // 3) Other captured, account-scoped series.
  ['audienceDemographics',  'audience_demographics',       BY_ACCOUNT],
  ['audienceGeo',           'audience_geo',                BY_ACCOUNT],
  ['audienceSources',       'audience_sources',            BY_ACCOUNT],
  ['playlistFollowerSnapshots', 'playlist_follower_snapshots', BY_ACCOUNT],
  ['platformPlacements',    'platform_placements',         BY_ACCOUNT],
  ['platformMilestones',    'platform_milestones',         BY_ACCOUNT],
  ['milestones',            'milestones',                  BY_ACCOUNT],
  ['shazamCounts',          'shazam_counts',               BY_ACCOUNT],
  ['catalogAlbumStats',     'catalog_album_stats',         BY_ACCOUNT],
  // 2026-09-27 optimize-16 held-writes: migration 061's D6 capture figures.
  ['accountWindowStats',    'account_window_stats',        BY_ACCOUNT],
  ['audienceAgeGender',     'audience_age_gender',         BY_ACCOUNT],
  ['commentCaptureOutcomes','comment_capture_outcomes',    BY_ACCOUNT],
  // 1.9 Plan F: the "is this a place?" answers. No schema file: the first
  // answer makes the table, so most databases do not hold it (MADE_ON_FIRST_WRITE).
  ['placeNameAnswers',      'place_name_answers',          BY_ACCOUNT, MADE_ON_FIRST_WRITE],
  // 4) Pitching.
  ['pitchStatusEvents',     'pitch_status_events',         BY_ACCOUNT],
  ['pitchSubmissions',      'pitch_submissions',           BY_ACCOUNT],
  ['amazonAlbumPitches',    'amazon_album_pitches',        BY_ACCOUNT],
  ['pitchArtistStats',      'pitch_artist_stats',          BY_ACCOUNT],
  ['pitchBandStats',        'pitch_band_stats',            BY_ACCOUNT],
  ['pitchSongStats',        'pitch_song_stats',            BY_ACCOUNT],
  // 2026-09-27 optimize-16 held-writes: migration 060's D5 merge undo log.
  ['pitchTwinMergeLog',     'pitch_twin_merge_log',        BY_ACCOUNT],
  // 2026-09-27 optimize-16 held writes (batch 2): migration 063's D18 ledger.
  ['corrections',           'corrections',                 BY_ACCOUNT],
  // 5) Owner-written records.
  ['goals',                 'goals',                       BY_ACCOUNT],
  // 069 task facts are keyed by note id with no FK (see 069), so they go
  // with the artist's notes explicitly, before the notes they describe.
  ['taskMeta',              'journal_task_meta',           { where: 'note_id IN (SELECT id FROM journal_notes WHERE account_id = ?)', binds: 1 }],
  ['notes',                 'journal_notes',               BY_ACCOUNT],
  ['savedQuestions',        'saved_investigations',        BY_ACCOUNT],
  ['reportCompositions',    'report_compositions',         BY_ACCOUNT],
  // 2026-09-25 optimize-16 w1e (u15): migration 059's two owner objects.
  ['releaseWindows',        'release_windows',             BY_ACCOUNT],
  ['hiddenSpans',           'chart_hidden_spans',          BY_ACCOUNT],
  // 6) Release-derived children, then releases, then release tombstones.
  ['releaseGeo',            'release_geo',                 BY_ACCOUNT_OR_RELEASE],
  ['releaseInsights',       'release_insights',            BY_ACCOUNT_OR_RELEASE],
  ['releaseSources',        'release_sources',             BY_ACCOUNT_OR_RELEASE],
  ['releaseWindowStats',    'release_window_stats',        BY_ACCOUNT_OR_RELEASE],
  ['releaseMetricPoints',   'release_metric_points',       BY_RELEASE],
  ['releaseTracks',         'release_tracks',              BY_RELEASE],
  ['releases',              'releases',                    BY_ACCOUNT],
  ['deletedReleases',       'deleted_releases',            BY_ACCOUNT],
  // 7) Other artist-level tables; personas last (releases / platforms /
  //    saved questions / compositions reference persona_id ON DELETE SET NULL,
  //    and those rows are already gone).
  ['streamImports',         'stream_imports',              BY_ACCOUNT],
  ['platforms',             'account_platforms',           BY_ACCOUNT],
  ['personas',              'personas',                    BY_ACCOUNT],
].map(([key, table, scope, made]) => Object.freeze({
  key, table, where: scope.where, binds: scope.binds, madeOnFirstWrite: made === MADE_ON_FIRST_WRITE,
})));

// A step whose table is absent: a table made on first write that is absent
// was never written, so it holds 0 rows; any other absent table (an older
// schema) could not be counted (null).
function _absentCount(step) { return step.madeOnFirstWrite ? 0 : null; }

function _existingTables(db) {
  return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
}

/**
 * READ-ONLY dry run of purgeAccountData: how many rows removing this artist
 * would erase, per table, from this Mac's database. Writes nothing. Powers the
 * Remove-artist confirmation ("X posts, Y daily readings, … on this Mac").
 *
 * Counts are exact row counts of what the purge deletes, with two
 * owner-facing summaries that match what the owner can see: `notes` counts live
 * journal notes (deleted_at IS NULL — soft-deleted notes are erased too, but
 * the owner never sees them) and `goals` counts every goal, live or archived.
 * A table missing from this database (older schema) reports null, never 0;
 * a table made on first write (madeOnFirstWrite) and absent reports 0.
 *
 * Also reports the date span of the artist's daily readings (min/max
 * snapshot_date — capture data, never the wall clock); null when none.
 */
// The one shape of "what blocks removing this artist" (1.7 §11.5), used by
// the preview sheet and by the purge's refusal, so both show the same numbers.
function _removalBlockedBy(db, accountId) {
  const g = require('./files').artistRemovalFileGuard({ accountId }, { db });
  if (!g.blocked) return null;
  return { files: g.items + g.deletedItems, deletedFiles: g.deletedItems, versions: g.versions, filesOnReleases: g.onReleases,
    events: g.events, eventsOnReleases: g.eventsOnReleases, eventTasks: g.eventTasks, reason: g.reason };
}

function previewAccountRemoval({ accountId }) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId) return { ok: false, reason: 'missing-args' };
  const have = _existingTables(db);
  const tables = {};
  for (const step of ACCOUNT_PURGE_PLAN) {
    if (!have.has(step.table)) { tables[step.key] = _absentCount(step); continue; }
    const args = new Array(step.binds).fill(accountId);
    tables[step.key] = db.prepare(`SELECT COUNT(*) AS n FROM ${step.table} WHERE ${step.where}`).get(...args).n;
  }
  const liveNotes = have.has('journal_notes')
    ? db.prepare('SELECT COUNT(*) AS n FROM journal_notes WHERE account_id = ? AND deleted_at IS NULL').get(accountId).n
    : null;
  // A table that couldn't be counted makes the total unknown (null), never a partial sum.
  const pitchRows = (tables.pitchSubmissions == null || tables.amazonAlbumPitches == null)
    ? null
    : tables.pitchSubmissions + tables.amazonAlbumPitches;
  let span = null;
  if (have.has('daily_snapshots')) {
    const r = db.prepare('SELECT MIN(snapshot_date) AS first, MAX(snapshot_date) AS last FROM daily_snapshots WHERE account_id = ?').get(accountId);
    if (r && r.first) span = { firstCapture: r.first, lastCapture: r.last };
  }
  const account = db.prepare('SELECT name, archived_at FROM accounts WHERE id = ?').get(accountId) || null;
  // 1.7 (§11.5): what would make the removal refuse (files / events to move
  // first), so the sheet can say so before the owner confirms. null = none.
  const blockedBy = (have.has('file_items') || have.has('events')) ? _removalBlockedBy(db, accountId) : null;
  return {
    ok: true,
    blockedBy,
    accountId,
    name: account ? account.name : null,
    archived: !!(account && account.archived_at),
    summary: {
      posts: tables.posts,
      dailyReadings: tables.snapshots,
      releases: tables.releases,
      notes: liveNotes,
      goals: tables.goals,
      comments: tables.comments,
      savedQuestions: tables.savedQuestions,
      pitchRows,
      platforms: tables.platforms,
    },
    span,
    tables,
  };
}

/**
 * Hard-delete EVERYTHING this Mac's database holds for ONE artist account on
 * full-account removal (hardening fix #7, extended by optimize-16 w0-11).
 * See ACCOUNT_PURGE_PLAN above for the rule and the exact table list: every
 * account_id ON DELETE CASCADE table plus the post/release children, i.e. the
 * artist's posts, comments, daily readings, audience captures, releases (and
 * their children + tombstones), stream imports, pitching rows, goals, journal
 * notes, saved questions, report compositions, platforms and personas.
 *
 * Callers: accounts-store.removeAccount, INSIDE scrapeGate.withAccountQuiesced
 * (no in-flight scrape can write back after the purge) and LOCK_ACCOUNTS.
 *
 * Scoped strictly to `accountId` (every DELETE is `WHERE account_id = ?` or a
 * post/release/run subquery on this account). ONE transaction — a mid-delete
 * crash can never leave half-purged data. Idempotent: a re-removal deletes 0
 * rows. A table missing from this database (older schema) is skipped (null;
 * a madeOnFirstWrite table is skipped as 0: it was never written).
 *
 * Returns { ok, <countKey>: n, …, tables: { <countKey>: n|null } }. The legacy
 * top-level keys (posts, snapshots, comments, metricPoints, releases,
 * releaseMetricPoints, streamImports, personas, platforms) are kept.
 */
function purgeAccountData({ accountId }) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId) return { ok: false, reason: 'missing-args' };
  const have = _existingTables(db);
  const tables = {};
  // 1.7 (067 files / 066 events, §11.5): files and events are never deleted
  // with an artist. While the artist still has any, the removal refuses with a
  // plain reason and deletes nothing; the owner moves them first
  // (files.moveArtistContent). Checked inside the purge's own transaction.
  let stranded = null;
  withTransaction(() => {
    if (have.has('file_items') || have.has('events')) {
      stranded = _removalBlockedBy(db, accountId);
      if (stranded) return;
    }
    for (const step of ACCOUNT_PURGE_PLAN) {
      if (!have.has(step.table)) { tables[step.key] = _absentCount(step); continue; }
      const args = new Array(step.binds).fill(accountId);
      tables[step.key] = db.prepare(`DELETE FROM ${step.table} WHERE ${step.where}`).run(...args).changes;
    }
  });
  if (stranded) {
    return { ok: false, reason: 'has-content', error: stranded.reason, blockedBy: stranded };
  }
  const out = { ok: true };
  for (const [k, v] of Object.entries(tables)) out[k] = v == null ? 0 : v;
  out.tables = tables;
  return out;
}

module.exports = {
  upsertAccount, archiveAccount, upsertPlatform, deletePlatformsExcept, mirrorAccountsData,
  purgePlatformData, platformDataScope, purgeAccountData, previewAccountRemoval, ACCOUNT_PURGE_PLAN,
};
