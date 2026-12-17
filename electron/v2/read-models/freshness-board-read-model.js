'use strict';

// Coordination & Freshness Board read model (Phase 7).
//
// computeFreshnessBoard(accountId?, opts) folds per-peer connection_freshness
// heartbeats into ONE entry per connection ("freshest across all peers"),
// grouped per artist → per persona → per connection, and computes an absolute
// per-base-platform cadence status against the SYNCED-clock now.
//
// loadSyncStatus() in sync-read-model.js stays UNCHANGED — this is additive and
// uses a DISTINCT, absolute, wall-time cadence (not that model's account-relative
// anchor). The two must never be "unified".
//
// House conventions (match sync-read-model.js):
//   - tryDb() swallows a missing/un-bootstrapped DB.
//   - Honest empty: an empty/unavailable DB returns { artists: [] } — never throws.
//   - Synchronous, parameterized SQL only.
//   - Genuine 0 (row_count) is preserved.
//
// CADENCE, 2026-09-24 optimize-16 U26 — FROM THE CAPTURE LANE, NOT 3/3/5.
// The old "LOCKED 3/3/5" (social 3d, streaming 3d, pitching 5d) predates the
// owner's 2026-09-01 cadence ruling: official-API platforms collect full
// history twice a day, browser-scraped platforms stay daily, and For-Artists
// dashboards are captured by hand roughly weekly. A single 3-day bar called a
// weekly hand capture stale four days early and let an API lane sit silent for
// three days before anyone was told.
//
// Each connection now has a CADENCE LANE with an EXPECTED INTERVAL:
//   api          0.5 d   source_origin 'api' (twice-daily API collection)
//   browser      1 d     source_origin 'scrape' (daily browser collector)
//   for-artists  7 d     source_origin 'passive' / 'imported' (hand capture
//                        of a platform's own artist dashboard, or a CSV)
//   pitching     7 d     pitching bases / tier, whatever the origin
// The lane is read off the connection's own freshest heartbeat. A connection
// with no heartbeat ('never') has its lane inferred from the base platform
// (pitching bases → pitching, For-Artists streaming bases → for-artists,
// anything else → browser) purely so cadenceDaysByBasePlatform can state one;
// its status is 'never' either way.
//
//   staleAfterDays = STALE_AFTER_INTERVALS (3) × expected interval
//   stale    = age > staleAfterDays
//   due-soon = age > 4/5 of staleAfterDays (the old ratio, kept)
//   fresh    = otherwise
// Override per tier via `cadenceDaysByTier` is still honoured (a stated
// stale-after in days) so an explicit caller setting wins over the lane.
//
// SYNCED-CLOCK SEAM (§5): `nowSyncedIso` is INJECTED. The sync-clock authority
// (electron/mesh/sync-clock.js) is OWNED BY PHASE 5 and deferred — we do NOT
// import it. Absent an injected value we fall back to new Date().toISOString()
// (OS clock), which still emits canonical ISO-8601 UTC.

const { tryDb } = require('../db/helpers/db-safe');
const { getBaseService } = require('../db/helpers/base-platform');
const { isForArtistsService } = require('./presentation/platform-registry');

const DAY_MS = 24 * 60 * 60 * 1000;

// U26 · expected capture interval per cadence lane (days). See the header.
const EXPECTED_INTERVAL_DAYS_BY_LANE = Object.freeze({
  api: 0.5,
  browser: 1,
  'for-artists': 7,
  pitching: 7,
});
// A connection is stale once it has missed this many expected captures.
const STALE_AFTER_INTERVALS = 3;
// Kept for callers/tests that read it: the stale-after days per source tier
// under the DEFAULT lane for that tier (social → browser, streaming →
// for-artists, pitching → pitching). The board itself grades by LANE.
const DEFAULT_CADENCE_DAYS_BY_TIER = Object.freeze({
  social: EXPECTED_INTERVAL_DAYS_BY_LANE.browser * STALE_AFTER_INTERVALS,
  streaming: EXPECTED_INTERVAL_DAYS_BY_LANE['for-artists'] * STALE_AFTER_INTERVALS,
  pitching: EXPECTED_INTERVAL_DAYS_BY_LANE.pitching * STALE_AFTER_INTERVALS,
});

const ORIGIN_LANE = Object.freeze({
  api: 'api',
  scrape: 'browser',
  passive: 'for-artists',
  imported: 'for-artists',
});

// base_platform → source_tier inference, for 'never'-state connections that
// have no heartbeat to read a tier from. Folded base services only.
// Streaming (for-Artists) bases come from the platform registry, the one
// main-process list (1.9 Plan E N3); it folds `applemusic` and `apple` alike,
// so a stored `applemusic` base grades as streaming (N10).
const SOCIAL_BASES = new Set(['instagram', 'tiktok', 'facebook', 'youtube', 'twitter', 'x']);
const PITCHING_BASES = new Set(['groover', 'submithub', 'dailyplaylists']);

// ---- UNROSTERED HEARTBEATS (the passive for-Artists lane) ------------------
// A heartbeat with no live account_platforms parent is not automatically an
// archived connection. Passive/import-shaped captures NEVER get a roster row —
// they are captured by hand, per base platform, and nothing writes them into
// account_platforms — so grounding the whole board in the roster made real
// captured connections invisible and made the pitch lane claim "no freshness
// row" for connections that have one.
//
// The gate is read off migration 034's own CHECK enum
// (`source_origin IN ('scrape','api','passive','imported')`, mirrored by
// VALID_ORIGINS in write-models/connection-freshness.js), NOT off a hardcoded
// platform list: 'scrape' is the ONE roster-managed origin (a scraper config
// implies a roster row), so a scrape-origin orphan is the genuine archived case
// and stays omitted — deleting a scraper config must keep hiding its card. The
// remaining three are exactly migration 009's stream_imports set, i.e. the
// origins that arrive without a roster row.
const ROSTER_MANAGED_ORIGINS = Object.freeze(new Set(['scrape']));
const UNROSTERED_ORIGINS = Object.freeze(new Set(['api', 'passive', 'imported']));

// The one origin that is a shared per-base capture SESSION (one storage per
// base platform, shared across artists by construction — see the capture
// sessions module). 'imported'/'api' orphans are real, but they are not a
// session, so they never claim sharedSession.
const SHARED_SESSION_ORIGIN = 'passive';

// R17 (1.9 Plan A): what this board's freshness is measured against — the
// (synced) calendar clock, never the account's own last capture, which is
// sync-read-model.js's answer ('since-last-capture'). Carried on every
// returned board so a screen can say which rule it shows.
const BOARD_BASIS = 'calendar';

const EMPTY_BOARD = Object.freeze({
  artists: Object.freeze([]),
  generatedSyncedAt: null,
  cadenceDaysByBasePlatform: Object.freeze({}),
  coordinationOnline: true,
  basis: BOARD_BASIS,
});

function _emptyBoard(nowIso) {
  return {
    artists: [],
    generatedSyncedAt: nowIso,
    cadenceDaysByBasePlatform: {},
    coordinationOnline: true,
    basis: BOARD_BASIS,
  };
}

/**
 * Infer the source_tier from a folded base_platform (used for 'never' rows that
 * carry no heartbeat). Defaults to 'social' (the most conservative cadence) when
 * the base is unknown, so an unrecognized social-like connection isn't treated
 * as the longer pitching window.
 */
function _tierForBase(base) {
  if (SOCIAL_BASES.has(base)) return 'social';
  if (isForArtistsService(base)) return 'streaming';
  if (PITCHING_BASES.has(base)) return 'pitching';
  return 'social';
}

/**
 * _cadenceLane(base, tier, origin) → 'api' | 'browser' | 'for-artists' | 'pitching'
 * U26. Pitching wins (a pitch dashboard is a weekly hand capture whatever
 * wrote it); otherwise the heartbeat's own source_origin decides. With no
 * origin (a 'never' connection) the base platform stands in.
 */
function _cadenceLane(base, tier, origin) {
  if (tier === 'pitching' || PITCHING_BASES.has(base)) return 'pitching';
  if (origin && ORIGIN_LANE[origin]) return ORIGIN_LANE[origin];
  if (isForArtistsService(base)) return 'for-artists';
  return 'browser';
}

/** staleAfterDays for a lane = STALE_AFTER_INTERVALS × its expected interval. */
function staleAfterDaysForLane(lane) {
  const d = EXPECTED_INTERVAL_DAYS_BY_LANE[lane];
  return d == null ? null : d * STALE_AFTER_INTERVALS;
}

/**
 * computeFreshnessBoard(accountId?, { nowSyncedIso, cadenceDaysByTier } = {})
 *
 * @param {string} [accountId] — scope to one artist; omit/null → all artists
 * @param {object} [opts]
 * @param {string} [opts.nowSyncedIso]      — injected synced-clock ISO (OS fallback)
 * @param {object} [opts.cadenceDaysByTier] — override { social, streaming, pitching }
 * @returns {{ artists, generatedSyncedAt, cadenceDaysByBasePlatform, coordinationOnline, basis }}
 */
function computeFreshnessBoard(accountId = null, { nowSyncedIso = null, cadenceDaysByTier = null } = {}) {
  const nowIso = nowSyncedIso || new Date().toISOString();
  const nowMs = Date.parse(nowIso);

  // Explicit per-tier overrides only — the default is the lane's own cadence.
  const tierOverride = cadenceDaysByTier && typeof cadenceDaysByTier === 'object' ? cadenceDaysByTier : {};
  const staleAfterFor = (tier, lane) => (
    tierOverride[tier] != null ? Number(tierOverride[tier]) : staleAfterDaysForLane(lane)
  );

  const db = tryDb();
  if (!db) return _emptyBoard(nowIso);

  // ---- Live connection roster (LEFT JOIN base) ----------------------------
  // The board is grounded in account_platforms (the live roster). A
  // connection_freshness row with no live parent here is ARCHIVED (omitted).
  // Grouping persona comes from the LIVE account_platforms.persona_id, NEVER the
  // heartbeat's persona_id hint.
  let connRows = [];
  try {
    const clauses = ['a.archived_at IS NULL'];
    const params = [];
    if (accountId) {
      clauses.push('ap.account_id = ?');
      params.push(accountId);
    }
    connRows = db.prepare(`
      SELECT ap.account_id   AS account_id,
             a.name          AS account_name,
             ap.platform_key AS platform_key,
             ap.base_platform AS base_platform,
             ap.persona_id   AS persona_id,
             p.name          AS persona_name
        FROM account_platforms ap
        JOIN accounts a ON a.id = ap.account_id
        LEFT JOIN personas p ON p.id = ap.persona_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY a.name, ap.persona_id, ap.platform_key
    `).all(...params);
  } catch (_) {
    return _emptyBoard(nowIso);
  }

  // ---- Heartbeats for the in-scope artists --------------------------------
  let beatRows = [];
  try {
    const clauses = [];
    const params = [];
    if (accountId) {
      clauses.push('account_id = ?');
      params.push(accountId);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    beatRows = db.prepare(`
      SELECT account_id, platform_key, peer_id, base_platform,
             last_captured_synced_at, source_tier, source_origin,
             capture_outcome, row_count, last_run_id
        FROM connection_freshness
        ${where}
    `).all(...params);
  } catch (_) {
    // connection_freshness absent (pre-034 DB) → every connection is 'never'.
    beatRows = [];
  }

  // ---- UNROSTERED heartbeats (DB-WIDE, then filtered to scope) ------------
  // Computed from UNSCOPED queries even when the board call is scoped, because
  // sharedSession is a whole-DB fact: a scoped board still has to know that the
  // same base platform's passive session is shared with another artist.
  //
  // One entry per (account_id, platform_key) that (1) has no live
  // account_platforms row, (2) belongs to a non-archived account, and (3) whose
  // NEWEST heartbeat carries a non-roster-managed origin (see the enum note
  // above). Origin is read off the newest heartbeat because that is the current
  // nature of the capture; a connection whose latest beat is a scrape is a
  // roster-managed connection whose roster row is gone — the archived case.
  const orphanConns = []; // in-scope, board-shaped rows
  const sharedSessionAccountsByBase = new Map(); // base_platform -> Set(accountId)
  try {
    const liveAccountNames = new Map();
    const liveAccountRows = db.prepare('SELECT id, name FROM accounts WHERE archived_at IS NULL').all();
    for (const a of liveAccountRows) {
      liveAccountNames.set(String(a.id), a.name);
    }

    // PERF-154-6 (finding 7): account_platforms and connection_freshness below
    // are bounded to LIVE accounts (archived_at IS NULL) instead of reading
    // every tenant's rows unconditionally. This changes NOTHING about the
    // result: every row belonging to a non-live account was already discarded
    // a few lines down (`if (!liveAccountNames.has(acctId)) continue;`) before
    // it could affect orphanConns or sharedSessionAccountsByBase — so bounding
    // the reads up front just stops fetching rows that were guaranteed to be
    // thrown away. The DB-WIDE (not accountId-scoped) posture is UNCHANGED —
    // sharedSession is still a whole-roster fact even for a scoped board call
    // (see the comment above this try block); "bounded" here means "live
    // accounts only", never "this one account only".
    const liveIds = liveAccountRows.map((a) => a.id);
    const liveIdPlaceholders = liveIds.map(() => '?').join(',');

    const rosterPairs = new Set();
    if (liveIds.length) {
      const rosterRows = db.prepare(
        `SELECT account_id, platform_key FROM account_platforms WHERE account_id IN (${liveIdPlaceholders})`
      ).all(...liveIds);
      for (const ap of rosterRows) {
        rosterPairs.add(`${ap.account_id} ${ap.platform_key}`);
      }
    }
    const allBeats = liveIds.length ? db.prepare(`
      SELECT account_id, platform_key, base_platform, source_origin, last_captured_synced_at
        FROM connection_freshness
       WHERE account_id IN (${liveIdPlaceholders})
    `).all(...liveIds) : [];

    // Newest heartbeat per (account, platform).
    const newestByConn = new Map();
    for (const b of allBeats) {
      const key = `${b.account_id} ${b.platform_key}`;
      const prev = newestByConn.get(key);
      if (!prev || (b.last_captured_synced_at || '').localeCompare(prev.last_captured_synced_at || '') > 0) {
        newestByConn.set(key, b);
      }
    }

    for (const [key, b] of newestByConn) {
      if (rosterPairs.has(key)) continue;
      const acctId = String(b.account_id);
      if (!liveAccountNames.has(acctId)) continue;
      const origin = b.source_origin;
      if (ROSTER_MANAGED_ORIGINS.has(origin) || !UNROSTERED_ORIGINS.has(origin)) continue;

      const base = b.base_platform || getBaseService(b.platform_key);
      if (origin === SHARED_SESSION_ORIGIN) {
        if (!sharedSessionAccountsByBase.has(base)) sharedSessionAccountsByBase.set(base, new Set());
        sharedSessionAccountsByBase.get(base).add(acctId);
      }
      if (accountId && acctId !== String(accountId)) continue;
      orphanConns.push({
        account_id: b.account_id,
        account_name: liveAccountNames.get(acctId),
        platform_key: b.platform_key,
        base_platform: base,
        // An unrostered connection has NO live persona: the board's grouping
        // persona always comes from account_platforms.persona_id and never from
        // the heartbeat's persona_id HINT, so these group at the artist level.
        persona_id: null,
        persona_name: null,
        _rostered: false,
        _sharedOrigin: origin,
      });
    }
  } catch (_) {
    // accounts / account_platforms / connection_freshness unavailable → the
    // rostered board is still honest on its own.
  }

  for (const conn of orphanConns) {
    conn._sharedSession = conn._sharedOrigin === SHARED_SESSION_ORIGIN
      ? ((sharedSessionAccountsByBase.get(conn.base_platform) || new Set()).size >= 2)
      : false;
  }

  if (connRows.length === 0 && orphanConns.length === 0) return _emptyBoard(nowIso);

  // ---- Peer roster (labels + revocation) ----------------------------------
  // peer_label = sync_peers.device_label; revoked = revoked_at IS NOT NULL OR
  // is_current_member = 0. Built once, looked up per fold.
  const peerInfo = new Map(); // peer_id -> { label, revoked }
  try {
    const peers = db.prepare(
      'SELECT peer_id, device_label, is_current_member, revoked_at FROM sync_peers'
    ).all();
    for (const pr of peers) {
      peerInfo.set(String(pr.peer_id), {
        label: pr.device_label || null,
        revoked: pr.revoked_at != null || Number(pr.is_current_member) === 0,
      });
    }
  } catch (_) {
    // sync_peers absent → unknown labels; treat all peers as non-revoked.
  }

  function peerLabel(peerId) {
    const info = peerInfo.get(String(peerId));
    const base = (info && info.label) || String(peerId);
    if (info && info.revoked) return `${base} (former teammate)`;
    return base;
  }
  function peerRevoked(peerId) {
    const info = peerInfo.get(String(peerId));
    return !!(info && info.revoked);
  }

  // Index heartbeats by connection natural key.
  const beatsByConn = new Map(); // `${account_id} ${platform_key}` -> [rows]
  for (const b of beatRows) {
    const key = `${b.account_id} ${b.platform_key}`;
    if (!beatsByConn.has(key)) beatsByConn.set(key, []);
    beatsByConn.get(key).push(b);
  }

  // ---- Fold one connection's per-peer heartbeats to a single entry --------
  function foldConnection(conn) {
    const base = conn.base_platform || getBaseService(conn.platform_key);
    const key = `${conn.account_id} ${conn.platform_key}`;
    const beats = beatsByConn.get(key) || [];

    // Sort all heartbeats newest-first (ISO string compare is valid under the
    // canonical format) for alsoCapturedBy ordering.
    const sorted = beats.slice().sort((a, b) =>
      (b.last_captured_synced_at || '').localeCompare(a.last_captured_synced_at || '')
    );

    // Freshest NON-error heartbeat, preferring non-revoked peers. A revoked
    // peer only wins if NO non-revoked peer has a non-error heartbeat.
    const nonError = sorted.filter((r) => r.capture_outcome !== 'error');
    const nonErrorLive = nonError.filter((r) => !peerRevoked(r.peer_id));
    const freshest = nonErrorLive[0] || nonError[0] || null;

    // Freshest overall (including errors) — used to surface lastAttemptError.
    const freshestOverall = sorted[0] || null;
    const lastAttemptError = !!(freshestOverall && freshestOverall.capture_outcome === 'error');

    let status;
    let lastCapturedSyncedAt;
    let freshestPeerId;
    let freshestPeerLabel;
    let rowCount;
    let captureOutcome;
    let tier;
    let lane;

    if (!freshest) {
      // No non-error heartbeat → 'never' (but lastAttemptError may still be set
      // if an error heartbeat exists). Tier inferred from the base.
      status = 'never';
      lastCapturedSyncedAt = null;
      freshestPeerId = null;
      freshestPeerLabel = null;
      // HARD-023: a never-captured connection has NO row count to report. Emit
      // null (renders "—"), NOT a fabricated 0 (renders "0 rows"). Honesty:
      // absent data must stay absent end-to-end.
      // NOTE(S3 HARD-023): relax controller.js:227 so this null survives — its
      // `Number(conn.rowCount || 0)` coerces null back to 0; that coercion is
      // S3-owned and must change there, not here.
      rowCount = null;
      captureOutcome = freshestOverall ? freshestOverall.capture_outcome : null;
      tier = _tierForBase(base);
      lane = _cadenceLane(base, tier, freshestOverall ? freshestOverall.source_origin : null);
    } else {
      tier = freshest.source_tier || _tierForBase(base);
      lane = _cadenceLane(base, tier, freshest.source_origin);
      const cadenceDays = staleAfterFor(tier, lane);
      const capturedMs = Date.parse(freshest.last_captured_synced_at);
      // Integer-ms thresholds. Using `0.8 * cadenceDays` drifts in IEEE-754
      // (0.8 * 3 === 2.4000000000000004), which mislabels a connection captured
      // at EXACTLY the 80% mark as 'fresh'. `cadenceMs * 4 / 5` is integer-exact
      // at every lane's stale-after (1.5d / 3d / 21d), so the boundary lands
      // precisely.
      const cadenceMs = cadenceDays * DAY_MS;
      const dueSoonMs = (cadenceMs * 4) / 5;
      const ageMs = nowMs - capturedMs;

      // U26: stale = age STRICTLY past the threshold (due-soon still begins
      // AT the 80% mark, as before).
      if (ageMs < dueSoonMs) status = 'fresh';
      else if (ageMs <= cadenceMs) status = 'due-soon';
      else status = 'stale';

      lastCapturedSyncedAt = freshest.last_captured_synced_at;
      freshestPeerId = freshest.peer_id;
      freshestPeerLabel = peerLabel(freshest.peer_id);
      rowCount = freshest.row_count != null ? Number(freshest.row_count) : 0;
      captureOutcome = freshest.capture_outcome;
    }

    // alsoCapturedBy = every OTHER peer's heartbeat (not the freshest pick),
    // recency-desc. One entry per peer (its newest beat).
    const seenPeers = new Set();
    if (freshestPeerId != null) seenPeers.add(String(freshestPeerId));
    const alsoCapturedBy = [];
    for (const r of sorted) {
      const pid = String(r.peer_id);
      if (seenPeers.has(pid)) continue;
      seenPeers.add(pid);
      alsoCapturedBy.push({
        peerId: r.peer_id,
        peerLabel: peerLabel(r.peer_id),
        at: r.last_captured_synced_at,
      });
    }

    return {
      platformKey: conn.platform_key,
      basePlatform: base,
      sourceTier: tier,
      // U26: the capture lane this connection was graded on, its expected
      // interval, and the age past which it is stale.
      cadenceLane: lane,
      expectedIntervalDays: EXPECTED_INTERVAL_DAYS_BY_LANE[lane],
      staleAfterDays: staleAfterFor(tier, lane),
      status,
      lastCapturedSyncedAt,
      freshestPeerId,
      freshestPeerLabel,
      rowCount,
      captureOutcome,
      lastAttemptError,
      alsoCapturedBy,
      // Advisory soft-lock / presence is deferred to Phase 5 — always null here.
      lock: null,
      // Whether a LIVE account_platforms row backs this connection. false = a
      // passive/import-shaped capture that never gets a roster row.
      rostered: conn._rostered !== false,
      // Only an unrostered passive capture can claim a shared per-base session;
      // a rostered/scrape connection says nothing either way.
      sharedSession: conn._rostered === false ? !!conn._sharedSession : null,
    };
  }

  // ---- Group: artist → persona → connections ------------------------------
  // Build cadence map (base_platform → days) only over base platforms that
  // actually appear in the live roster.
  const cadenceByBase = {};

  // Map: accountId -> { accountId, name, personas: Map(personaKey -> {personaId,label,connections:[]}) }
  const artistMap = new Map();
  const personaKeyOf = (personaId) => (personaId != null ? String(personaId) : '__artist__');

  // Rostered rows first, then the unrostered passive/import lane, so a live
  // roster connection never loses its place to an orphan.
  for (const conn of connRows.concat(orphanConns)) {
    const acctId = conn.account_id;
    if (!artistMap.has(acctId)) {
      artistMap.set(acctId, {
        accountId: acctId,
        name: conn.account_name,
        personaOrder: [],
        personas: new Map(),
      });
    }
    const artist = artistMap.get(acctId);

    const pKey = personaKeyOf(conn.persona_id);
    if (!artist.personas.has(pKey)) {
      // personaId null → the artist-level / "All" bucket.
      const label = conn.persona_id != null ? (conn.persona_name || conn.persona_id) : 'All';
      artist.personas.set(pKey, {
        personaId: conn.persona_id != null ? conn.persona_id : null,
        label,
        connections: [],
      });
      artist.personaOrder.push(pKey);
    }

    const folded = foldConnection(conn);
    artist.personas.get(pKey).connections.push(folded);

    // Record the stale-after used for this base platform. Where two
    // connections on one base sit in different lanes (a scraped and a
    // hand-captured one) the SHORTER bar is stated — the stricter claim.
    const days = folded.staleAfterDays;
    if (cadenceByBase[folded.basePlatform] == null || days < cadenceByBase[folded.basePlatform]) {
      cadenceByBase[folded.basePlatform] = days;
    }
  }

  const artists = [];
  for (const artist of artistMap.values()) {
    const personas = artist.personaOrder.map((pk) => {
      const p = artist.personas.get(pk);
      return { personaId: p.personaId, label: p.label, connections: p.connections };
    });
    artists.push({ accountId: artist.accountId, name: artist.name, personas });
  }

  return {
    artists,
    generatedSyncedAt: nowIso,
    cadenceDaysByBasePlatform: cadenceByBase,
    // Relay-health hydration is deferred to Phase 5 — default online.
    coordinationOnline: true,
    basis: BOARD_BASIS,
  };
}

module.exports = {
  computeFreshnessBoard,
  EMPTY_BOARD,
  DEFAULT_CADENCE_DAYS_BY_TIER,
  EXPECTED_INTERVAL_DAYS_BY_LANE,
  STALE_AFTER_INTERVALS,
  staleAfterDaysForLane,
  _cadenceLane,
};
