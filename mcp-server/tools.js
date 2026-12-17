'use strict';

// Fanmetrics — READ-ONLY MCP tool implementations.
//
// Pure query layer: every function takes an open node:sqlite DatabaseSync handle
// (opened read-only) plus args and returns a plain JSON-serializable object. No
// writes, ever. The stdio JSON-RPC transport lives in server.js; keeping the
// query logic here (transport-free) makes it unit-testable against a temp DB.
//
// Design goals:
//  - GRANULAR: small focused tools (artists, platforms, followers, listeners,
//    releases, release-metrics, posts) so a coding session can pull exactly the
//    slice it needs, plus describe_schema + run_select for open-ended reads.
//  - WEEKLY SWEEP: weeklySweep() composes everything a new report row needs and
//    reports coverage (what the app can fill vs what stays manual).

const { DatabaseSync } = require('node:sqlite');
const os = require('os');
const path = require('path');

// Default to the live Electron userData DB; override with SA_DB_PATH.
function resolveDbPath() {
  if (process.env.SA_DB_PATH) return process.env.SA_DB_PATH;
  return path.join(os.homedir(), 'Library', 'Application Support', 'fanmetrics', 'fanmetrics.sqlite');
}

function openDb(dbPath) {
  return new DatabaseSync(dbPath || resolveDbPath(), { readOnly: true });
}

// node:sqlite can hand back BigInt for large INTEGERs; JSON.stringify chokes on
// BigInt. Coerce BigInt→Number recursively so every result serializes cleanly.
function clean(value) {
  if (typeof value === 'bigint') return Number(value);
  if (Array.isArray(value)) return value.map(clean);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value)) out[k] = clean(value[k]);
    return out;
  }
  return value;
}

function _parsePayload(json) {
  try { return JSON.parse(json || '{}') || {}; } catch (_) { return {}; }
}

function _today() {
  // The server passes an explicit asOf in practice; this is only a fallback. We
  // intentionally avoid hardcoding and read the wall clock once here.
  return new Date().toISOString().slice(0, 10);
}

function _shiftDays(isoDate, deltaDays) {
  const d = new Date(`${isoDate}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

// ── Granular tools ──────────────────────────────────────────────────────────

function listArtists(db) {
  const rows = db.prepare(
    'SELECT id, name, archived_at FROM accounts ORDER BY (archived_at IS NOT NULL), name COLLATE NOCASE'
  ).all();
  return clean({ artists: rows });
}

function listPersonas(db, { accountId }) {
  if (!accountId) throw new Error('accountId is required');
  const rows = db.prepare(
    'SELECT id, name, is_primary FROM personas WHERE account_id = ? ORDER BY is_primary DESC, name COLLATE NOCASE'
  ).all(accountId);
  return clean({ accountId, personas: rows });
}

function listPlatforms(db, { accountId }) {
  if (!accountId) throw new Error('accountId is required');
  const rows = db.prepare(`
    SELECT ap.platform_key, ap.base_platform, ap.username, ap.label, ap.enabled,
           ap.persona_id, p.name AS persona_name
      FROM account_platforms ap
      LEFT JOIN personas p ON p.id = ap.persona_id
     WHERE ap.account_id = ?
     ORDER BY ap.base_platform, ap.platform_key
  `).all(accountId);
  return clean({ accountId, platforms: rows });
}

// Latest snapshot row per platform_key for an account, as of `asOf` (inclusive).
function _latestSnapshots(db, accountId, asOf) {
  return db.prepare(`
    SELECT ds.platform_key, ds.base_platform, ds.snapshot_date, ds.scraped_at,
           ds.followers, ds.followers_displayed, ds.followers_source,
           ds.followers_manual_override, ds.monthly_listeners, ds.listeners,
           ds.total_posts, ds.payload_json,
           ap.username, ap.persona_id, pe.name AS persona_name
      FROM daily_snapshots ds
      JOIN (
        SELECT platform_key, MAX(snapshot_date) AS md
          FROM daily_snapshots
         WHERE account_id = ? AND snapshot_date <= ?
         GROUP BY platform_key
      ) m ON ds.platform_key = m.platform_key AND ds.snapshot_date = m.md
      LEFT JOIN account_platforms ap ON ap.account_id = ds.account_id AND ap.platform_key = ds.platform_key
      LEFT JOIN personas pe ON pe.id = ap.persona_id
     WHERE ds.account_id = ?
     ORDER BY ds.base_platform, ds.platform_key
  `).all(accountId, asOf, accountId);
}

function getFollowers(db, { accountId, asOf }) {
  if (!accountId) throw new Error('accountId is required');
  const at = asOf || _today();
  const rows = _latestSnapshots(db, accountId, at).map((r) => ({
    platformKey: r.platform_key,
    basePlatform: r.base_platform,
    persona: r.persona_name || null,
    username: r.username || null,
    snapshotDate: r.snapshot_date,
    followers: r.followers_displayed != null ? r.followers_displayed : r.followers,
    followersRaw: r.followers,
    followersSource: r.followers_source || null,
    manualOverride: !!r.followers_manual_override,
  }));
  return clean({ accountId, asOf: at, followers: rows });
}

function getListeners(db, { accountId, asOf }) {
  if (!accountId) throw new Error('accountId is required');
  const at = asOf || _today();
  const rows = _latestSnapshots(db, accountId, at)
    .filter((r) => r.monthly_listeners != null || r.listeners != null)
    .map((r) => {
      const payload = _parsePayload(r.payload_json);
      return {
        platformKey: r.platform_key,
        basePlatform: r.base_platform,
        persona: r.persona_name || null,
        snapshotDate: r.snapshot_date,
        monthlyListeners: r.monthly_listeners,
        listeners: r.listeners,
        // Spotify timeline imports stash extra metrics in payload.
        extra: payload && typeof payload === 'object'
          ? { saves: payload.saves ?? null, streams: payload.streams ?? null }
          : null,
      };
    });
  return clean({ accountId, asOf: at, listeners: rows });
}

function listReleases(db, { accountId }) {
  if (!accountId) throw new Error('accountId is required');
  const rows = db.prepare(`
    SELECT id, title, release_type, release_date
      FROM releases WHERE account_id = ?
     ORDER BY (release_date IS NULL), release_date DESC, title COLLATE NOCASE
  `).all(accountId);
  return clean({ accountId, releases: rows });
}

// Latest metric point per platform for a release, as of `asOf` (inclusive).
function _latestReleaseMetrics(db, releaseId, asOf) {
  return db.prepare(`
    SELECT rmp.platform_key, rmp.captured_at, rmp.streams, rmp.saves,
           rmp.playlist_adds, rmp.listeners, rmp.shazams, rmp.purchases,
           rmp.source, rmp.payload_json
      FROM release_metric_points rmp
      JOIN (
        SELECT platform_key, MAX(captured_at) AS mc
          FROM release_metric_points
         WHERE release_id = ? AND captured_at <= ?
         GROUP BY platform_key
      ) m ON rmp.platform_key = m.platform_key AND rmp.captured_at = m.mc
     WHERE rmp.release_id = ?
     ORDER BY rmp.platform_key
  `).all(releaseId, asOf, releaseId);
}

function getReleaseMetrics(db, { accountId, releaseId, asOf }) {
  if (!accountId || !releaseId) throw new Error('accountId and releaseId are required');
  const at = asOf || _today();
  const rel = db.prepare(
    'SELECT id, title, release_type, release_date FROM releases WHERE id = ? AND account_id = ?'
  ).get(releaseId, accountId);
  if (!rel) throw new Error(`release ${releaseId} not found for account ${accountId}`);
  let total = 0;
  const platforms = _latestReleaseMetrics(db, releaseId, at).map((r) => {
    const payload = _parsePayload(r.payload_json);
    if (r.streams != null) total += Number(r.streams);
    return {
      platformKey: r.platform_key,
      capturedAt: r.captured_at,
      streams: r.streams,
      playlistAdds: r.playlist_adds,
      saves: r.saves,
      shazams: r.shazams,
      purchases: r.purchases,
      avgDailyListeners: payload.avg_daily_listeners ?? null,
      radioSpins: payload.radio_spins ?? null,
      source: r.source || null,
    };
  });
  return clean({
    accountId, asOf: at,
    release: { id: rel.id, title: rel.title, type: rel.release_type, releaseDate: rel.release_date },
    platforms,
    totalStreams: total,
  });
}

function listPosts(db, { accountId, since, until, platform, limit }) {
  if (!accountId) throw new Error('accountId is required');
  const cap = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const clauses = ['p.account_id = ?', 'p.deleted_at IS NULL'];
  const params = [accountId];
  if (since) { clauses.push('p.published_at >= ?'); params.push(since); }
  if (until) { clauses.push('p.published_at <= ?'); params.push(`${until}T23:59:59.999Z`); }
  if (platform) { clauses.push('p.base_platform = ?'); params.push(platform); }
  const rows = db.prepare(`
    SELECT p.id, p.platform_key, p.base_platform, p.post_type, p.caption, p.title,
           p.url, p.published_at,
           mp.likes, mp.comments, mp.views, mp.shares, mp.saves, mp.captured_at
      FROM posts p
      LEFT JOIN (
        SELECT pm.* FROM post_metric_points pm
          JOIN (SELECT post_id, MAX(captured_at) mc FROM post_metric_points GROUP BY post_id) x
            ON pm.post_id = x.post_id AND pm.captured_at = x.mc
      ) mp ON mp.post_id = p.id
     WHERE ${clauses.join(' AND ')}
     ORDER BY p.published_at DESC
     LIMIT ?
  `).all(...params, cap);
  const posts = rows.map((r) => ({
    id: r.id,
    platform: r.platform_key,
    basePlatform: r.base_platform,
    type: r.post_type,
    caption: (r.caption || r.title || '').slice(0, 280),
    url: r.url,
    publishedAt: r.published_at,
    latest: { likes: r.likes, comments: r.comments, views: r.views, shares: r.shares, saves: r.saves, capturedAt: r.captured_at },
  }));
  return clean({ accountId, since: since || null, until: until || null, platform: platform || null, count: posts.length, posts });
}

function getPost(db, { postId }) {
  if (postId == null) throw new Error('postId is required');
  const post = db.prepare(
    'SELECT id, account_id, platform_key, base_platform, post_type, caption, title, description, url, published_at FROM posts WHERE id = ?'
  ).get(postId);
  if (!post) throw new Error(`post ${postId} not found`);
  const history = db.prepare(
    'SELECT captured_at, likes, comments, views, shares, saves, engagement_rate FROM post_metric_points WHERE post_id = ? ORDER BY captured_at ASC'
  ).all(postId);
  return clean({ post, history });
}

// ── describe_schema + run_select (open-ended reads for coding sessions) ───────

function describeSchema(db, { table }) {
  if (table) {
    const cols = db.prepare(`PRAGMA table_info(${_safeIdent(table)})`).all();
    if (!cols.length) throw new Error(`unknown table: ${table}`);
    return clean({ table, columns: cols.map((c) => ({ name: c.name, type: c.type, notNull: !!c.notnull, pk: !!c.pk })) });
  }
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  ).all().map((t) => t.name);
  const schema = {};
  for (const t of tables) {
    schema[t] = db.prepare(`PRAGMA table_info(${_safeIdent(t)})`).all().map((c) => `${c.name} ${c.type}`);
  }
  return clean({ tables, schema });
}

function _safeIdent(name) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(name))) throw new Error(`invalid identifier: ${name}`);
  return name;
}

// Read-only SELECT passthrough. The connection is already read-only (writes
// throw), but we additionally reject non-read statements and multi-statements so
// the intent is unambiguous and the surface stays obviously safe.
function runSelect(db, { sql, limit }) {
  if (!sql || typeof sql !== 'string') throw new Error('sql is required');
  const trimmed = sql.trim().replace(/;\s*$/, '');
  if (/;/.test(trimmed)) throw new Error('only a single statement is allowed');
  if (!/^(select|with|pragma|explain)\b/i.test(trimmed)) {
    throw new Error('only SELECT / WITH / PRAGMA / EXPLAIN statements are allowed');
  }
  const cap = Math.min(Math.max(Number(limit) || 200, 1), 1000);
  const rows = db.prepare(trimmed).all();
  const capped = rows.length > cap;
  return clean({ rowCount: rows.length, capped, rows: capped ? rows.slice(0, cap) : rows });
}

// ── Composite: weekly sweep ───────────────────────────────────────────────────

// Everything needed to fill a new weekly report row for one artist, plus a
// coverage report (what the app supplies vs what still has to be entered by
// hand, because the app does not scrape/import that source yet).
function weeklySweep(db, { accountId, weekOf }) {
  if (!accountId) throw new Error('accountId is required');
  const account = db.prepare('SELECT id, name FROM accounts WHERE id = ?').get(accountId);
  if (!account) throw new Error(`account ${accountId} not found`);
  const at = weekOf || _today();
  const prior = _shiftDays(at, -7);

  const followersNow = getFollowers(db, { accountId, asOf: at }).followers;
  const followersPrior = getFollowers(db, { accountId, asOf: prior }).followers;
  const priorByKey = new Map(followersPrior.map((f) => [f.platformKey, f.followers]));
  const followers = followersNow.map((f) => ({
    ...f,
    priorWeek: priorByKey.has(f.platformKey) ? priorByKey.get(f.platformKey) : null,
    weekDelta: (f.followers != null && priorByKey.get(f.platformKey) != null)
      ? f.followers - priorByKey.get(f.platformKey) : null,
  }));

  const listeners = getListeners(db, { accountId, asOf: at }).listeners;

  // Per-release cumulative streams (as of weekOf) + a prior-week total for delta.
  const releaseRows = listReleases(db, { accountId }).releases;
  let catalogTotal = 0;
  let catalogPrior = 0;
  const releases = releaseRows.map((rel) => {
    const now = getReleaseMetrics(db, { accountId, releaseId: rel.id, asOf: at });
    const before = getReleaseMetrics(db, { accountId, releaseId: rel.id, asOf: prior });
    catalogTotal += now.totalStreams;
    catalogPrior += before.totalStreams;
    return {
      id: rel.id, title: rel.title, type: rel.release_type, releaseDate: rel.release_date,
      totalStreams: now.totalStreams,
      priorWeekTotal: before.totalStreams,
      weekDelta: now.totalStreams - before.totalStreams,
      platforms: now.platforms,
    };
  });

  const postsThisWeek = listPosts(db, { accountId, since: _shiftDays(at, -7), until: at, limit: 200 }).posts;

  // What the app can fill vs what stays manual — keyed to the spreadsheet's row.
  const coverage = {
    available: [
      'Followers per platform (TikTok, Instagram, YouTube, Spotify, Facebook — incl. persona split + manual overrides)',
      'Spotify monthly listeners',
      'Per-release Spotify streams + playlist adds + saves (CSV import)',
      'Per-release Apple Music streams + Shazams + Purchases (CSV import)',
      'Social posts published this week with views / likes / comments / shares',
    ],
    partialOrManual: [
      'Apple avg. daily listeners (artist-level) — app stores PER-RELEASE avg daily listeners in payload, not an artist-level figure',
      'YouTube Music subscribers / Pandora / Amazon / Soundcloud listeners — only present if a snapshot/import exists for that platform',
      'Per-release YouTube / Amazon / Pandora / Soundcloud streams — only present if imported (Spotify + Apple are the imported sources today)',
      'BandsInTown (BIT) opens/clicks/RSVP and email metrics — not tracked by the app',
    ],
    notes: 'Fields under partialOrManual will appear above only if data exists; otherwise enter them by hand. Streams are cumulative running totals (weekDelta = this week − prior week).',
  };

  return clean({
    artist: account.name,
    accountId,
    weekOf: at,
    priorWeek: prior,
    followers,
    listeners,
    catalog: { totalStreams: catalogTotal, priorWeekTotal: catalogPrior, weekDelta: catalogTotal - catalogPrior },
    releases,
    postsThisWeek,
    coverage,
  });
}

module.exports = {
  resolveDbPath,
  openDb,
  clean,
  tools: {
    listArtists,
    listPersonas,
    listPlatforms,
    getFollowers,
    getListeners,
    listReleases,
    getReleaseMetrics,
    listPosts,
    getPost,
    describeSchema,
    runSelect,
    weeklySweep,
  },
};
