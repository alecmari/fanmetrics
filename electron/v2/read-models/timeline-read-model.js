'use strict';

// Timeline read model (S3-T0, DESIGN-SPEC §4.2 data contract; §5 row "timeline
// composition — thin").
//
// PURE COMPOSITION — no new SQL tables. `loadTimeline` assembles six event
// lanes (posts/releases/pitching/milestones/imports/goals) plus a per-day
// event-count/heat feed for the month-grid (D4), reading straight out of the
// EXISTING tables/read models the rest of the product already trusts:
//   - posts                    (social posts — the Posts lane + heat's
//                                 engagement metric; STREAMING_CATALOG_BASE_
//                                 PLATFORMS excluded, matching goals-read-
//                                 model's cadence exclusion — a Spotify/YTM
//                                 catalog "post" is a release, not content)
//   - releases                 (the Releases lane — artist-level catalog)
//   - pitch_submissions +
//     pitch_status_events      (the Pitching lane — submitted/accepted/
//                                 rejected/status events)
//   - milestones                (the Milestones lane — see milestones-read-model.js)
//   - stream_imports + scrape_runs (the Imports lane — one row per import/
//                                 scrape-run DAY-event, not per raw run/row)
//   - goals                     (the Goals lane — window_anchor/deadline only;
//                                 live progress computation is a Goals-surface
//                                 concern, NOT re-derived here)
//
// WINDOWED (D1): every lane and eventsByDay entry is clipped to
// [startIso, endIso] ONLY. The read model does not know about "buffer" — the
// caller (renderer) is responsible for requesting ±1 window of buffer per D1;
// this file just honors whatever window it's given.
//
// eventsByDay HEAT PARITY (D4): the per-day `engagementTotal` is computed with
// the IDENTICAL formula calendar-read-model's day bucketing feeds into the
// calendar adapter's dayMetricRaw() — engagement = likes + comments (a real
// interaction count that does not divide by views), null when NO post that day
// carried a non-null likes/comments value (never a fabricated 0 day). We do not
// import calendar-read-model.js's loadCalendar() directly (it computes month-
// scoped, persona-scoped, buffered-range totals keyed by day-of-month number —
// a different shape than this window's day KEYS, which are absolute 'YYYY-MM-DD'
// strings possibly spanning a month boundary). Instead this file re-implements
// ONLY the engagement-sum formula against the same posts/post_metric_points
// join calendar-read-model.js uses, so a day's number here always agrees with
// what the calendar would show for that same day. DST-safe: day bucketing keys
// on the UTC calendar-date substring of published_at (substr(published_at,1,10)),
// the same convention calendar-read-model.js documents at length (CALPOST-1 /
// NAV1-DAY-TZ) — never local wall-clock Date methods.
//
// House conventions (mirrored from briefing-read-model.js / dashboard-read-model.js):
//  - `tryDb()` swallows a missing/un-bootstrapped DB and returns null.
//  - Every early-exit returns a FRESH top-level spread of frozen EMPTY (never
//    the frozen object itself) so a caller cannot reassign its top-level keys.
//    NOTE: the inner arrays/objects (lanes.posts, honesty.basedOn, etc.) are
//    the SAME frozen references every time, not fresh copies per call — a
//    caller mutating one (e.g. `.push()`) throws in strict mode rather than
//    silently succeeding, which is the intended guard, but don't mistake this
//    for a deep clone.
//  - Synchronous, parameterized SQL only. No async, no string-built SQL.
//  - `now` is INJECTABLE (default new Date().toISOString()) for deterministic
//    tests, matching coverage-read-model.js's / briefing-read-model.js's `now` seam.
//  - Escape NOTHING here — raw text passes through untouched (comment-intel's
//    convention: the renderer escapes at render time, never the read model).

const { tryDb } = require('../db/helpers/db-safe');
const { STREAMING_CATALOG_BASE_PLATFORMS } = require('./_metric-capability');
const { uniquePitchRows, curatorKey } = require('./_pitch-dedupe');

const EMPTY = Object.freeze({
  window: Object.freeze({ startIso: null, endIso: null }),
  lanes: Object.freeze({
    posts: Object.freeze([]),
    releases: Object.freeze([]),
    pitching: Object.freeze([]),
    milestones: Object.freeze([]),
    imports: Object.freeze([]),
    goals: Object.freeze([]),
  }),
  eventsByDay: Object.freeze({}),
  honesty: Object.freeze({ basedOn: Object.freeze([]), windowClamped: false }),
});

// Day-key: the UTC calendar-date substring of an ISO instant/date string.
// Matches calendar-read-model.js's CALPOST-1 / NAV1-DAY-TZ convention — never
// derive the day key from local wall-clock Date methods.
function _dayKey(isoLike) {
  if (!isoLike || typeof isoLike !== 'string') return null;
  return isoLike.length >= 10 ? isoLike.slice(0, 10) : null;
}

// Millisecond epoch for a bare 'YYYY-MM-DD' or full ISO instant, UTC-safe.
function _msUTC(isoLike) {
  if (!isoLike) return NaN;
  const s = String(isoLike).length <= 10 ? `${isoLike}T00:00:00Z` : isoLike;
  return new Date(s).getTime();
}

function _inWindow(isoLike, startMs, endMs) {
  const ms = _msUTC(isoLike);
  if (!Number.isFinite(ms)) return false;
  return ms >= startMs && ms <= endMs;
}

// SQL narrows candidates to the UTC calendar days touched by the requested
// instant window. The JS check remains authoritative because the stored date
// columns mix bare YYYY-MM-DD values with full ISO instants, and the public
// contract is millisecond-inclusive ([startMs, endMs]). This is a sargable
// superset for both representations; rows on the boundary days still get the
// exact legacy comparison below.
function _sqlWindowBounds(startMs, endMs) {
  const startDay = new Date(startMs).toISOString().slice(0, 10);
  const endDay = new Date(endMs).toISOString().slice(0, 10);
  return {
    start: startDay,
    end: `${endDay}T23:59:59.999Z`,
  };
}

function _bump(map, day, key) {
  if (!day) return;
  if (!map[day]) {
    map[day] = {
      counts: { posts: 0, releases: 0, pitching: 0, milestones: 0, imports: 0, goals: 0 },
      engagementTotal: null,
      _hasEngagement: false,
      _likes: 0,
      _comments: 0,
    };
  }
  map[day].counts[key] += 1;
}

/**
 * loadTimeline(accountId, { startIso, endIso, now? }) →
 *   { window, lanes, eventsByDay, honesty }
 *
 * Windowed (D1): every lane entry and eventsByDay key is clipped to
 * [startIso, endIso] inclusive. startIso/endIso accept either a bare
 * 'YYYY-MM-DD' date or a full ISO instant; malformed/missing bounds collapse
 * to the frozen EMPTY (honest — a caller error should never render a
 * fabricated window).
 *
 * `now` is injectable (default new Date().toISOString()) for deterministic
 * tests; it currently only feeds `honesty` bookkeeping (reserved for future
 * "future window" clamps) and is NOT used to derive the window itself — the
 * caller's startIso/endIso are authoritative (D1: pans/zooms are caller state).
 *
 * Returns a frozen EMPTY spread when the DB is unavailable, the account is
 * missing/archived, or the window bounds are unparseable.
 */
function loadTimeline(accountId, opts = {}) {
  const db = tryDb();
  if (!db) return { ...EMPTY, lanes: { ...EMPTY.lanes }, honesty: { ...EMPTY.honesty }, window: { ...EMPTY.window } };

  const startIso = opts && typeof opts.startIso === 'string' ? opts.startIso : null;
  const endIso = opts && typeof opts.endIso === 'string' ? opts.endIso : null;
  const startMs = _msUTC(startIso);
  const endMs = _msUTC(endIso);
  if (!startIso || !endIso || !Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs > endMs) {
    return { ...EMPTY, lanes: { ...EMPTY.lanes }, honesty: { ...EMPTY.honesty }, window: { ...EMPTY.window } };
  }
  const sqlWindow = _sqlWindowBounds(startMs, endMs);

  const account = db.prepare(
    'SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return { ...EMPTY, lanes: { ...EMPTY.lanes }, honesty: { ...EMPTY.honesty }, window: { ...EMPTY.window } };

  const basedOn = [];
  const eventsByDay = {};

  // ── Posts lane ─────────────────────────────────────────────────────────
  // Excludes streaming-catalog base platforms (spotify/youtubemusic) — their
  // "posts" are release/track rows, not social content (matches goals-read-
  // model's cadence exclusion + _metric-capability.js's shared constant).
  // Also feeds eventsByDay's engagement heat (likes+comments, latest metric
  // point per post) — the SAME join calendar-read-model.js uses.
  const catalogPlaceholders = Array.from(STREAMING_CATALOG_BASE_PLATFORMS).map(() => '?').join(',');
  const postRows = db.prepare(`
    SELECT p.id, p.external_post_id, p.platform_key, p.base_platform,
           p.published_at, p.caption, p.title, p.description, p.post_type,
           mp.views AS views, mp.likes AS likes, mp.comments AS comments
      FROM posts p
      LEFT JOIN (
        SELECT pm.post_id, pm.views, pm.likes, pm.comments
          FROM post_metric_points pm
          JOIN (
            SELECT post_id, MAX(captured_at) AS c FROM post_metric_points
             WHERE account_id = ?
             GROUP BY post_id
          ) lm ON lm.post_id = pm.post_id AND lm.c = pm.captured_at
      ) mp ON mp.post_id = p.id
     WHERE p.account_id = ?
       AND p.deleted_at IS NULL
       AND p.published_at IS NOT NULL
       AND p.published_at >= ?
       AND p.published_at <= ?
       AND p.base_platform NOT IN (${catalogPlaceholders})
     ORDER BY p.published_at ASC
  `).all(accountId, accountId, sqlWindow.start, sqlWindow.end, ...STREAMING_CATALOG_BASE_PLATFORMS);

  const posts = [];
  for (const row of postRows) {
    if (!_inWindow(row.published_at, startMs, endMs)) continue;
    const day = _dayKey(row.published_at);
    _bump(eventsByDay, day, 'posts');
    if (day) {
      const bucket = eventsByDay[day];
      if (row.likes != null) { bucket._likes += Number(row.likes); bucket._hasEngagement = true; }
      if (row.comments != null) { bucket._comments += Number(row.comments); bucket._hasEngagement = true; }
    }
    posts.push({
      id: row.id,
      externalPostId: row.external_post_id,
      platform: row.platform_key,
      basePlatform: row.base_platform,
      date: row.published_at,
      // Raw text — the renderer escapes. Fallback chain matches the house
      // caption convention (caption || title || description || 'Untitled post').
      title: row.caption || row.title || row.description || 'Untitled post',
      views: row.views != null ? Number(row.views) : null,
      postType: row.post_type || null,
    });
  }
  const hasPosts = db.prepare(`
    SELECT 1
      FROM posts
     WHERE account_id = ?
       AND deleted_at IS NULL
       AND published_at IS NOT NULL
       AND base_platform NOT IN (${catalogPlaceholders})
     LIMIT 1
  `).get(accountId, ...STREAMING_CATALOG_BASE_PLATFORMS);
  if (posts.length || hasPosts) basedOn.push('posts');

  // ── Releases lane ──────────────────────────────────────────────────────
  // Artist-level catalog. Streaming is never persona-scoped.
  const releaseRows = db.prepare(`
    SELECT id, title, release_type, release_date
      FROM releases
     WHERE account_id = ?
       AND release_date IS NOT NULL
       AND release_date >= ?
       AND release_date <= ?
     ORDER BY release_date ASC
  `).all(accountId, sqlWindow.start, sqlWindow.end);

  const releases = [];
  for (const row of releaseRows) {
    if (!_inWindow(row.release_date, startMs, endMs)) continue;
    const day = _dayKey(row.release_date);
    _bump(eventsByDay, day, 'releases');
    releases.push({
      id: row.id,
      title: row.title,
      date: row.release_date,
      releaseType: row.release_type || null,
    });
  }
  const hasReleases = db.prepare(`
    SELECT 1 FROM releases
     WHERE account_id = ? AND release_date IS NOT NULL
     LIMIT 1
  `).get(accountId);
  if (releaseRows.length || hasReleases) basedOn.push('releases');

  // ── Pitching lane ──────────────────────────────────────────────────────
  // Submitted events come from pitch_submissions.date_pitched (always
  // emitted, never suppressed). Resolutions (accepted/rejected) can be
  // reported from TWO sources: pitch_status_events.occurred_at (the
  // notification feed) and pitch_submissions.date_resolved (the submission's
  // own resolution date) — both can describe the SAME real-world resolution,
  // and the live data shows the notification can lag the true resolution
  // date by up to several days.
  //
  // S3 F7 (SUBMISSION-PREFERRED, orchestrator ruling — supersedes a simpler
  // "just dedup" fix): when a status event and a submission resolution share
  // (platform_key, track_title, curator_name, status), the SUBMISSION'S
  // date_resolved is ground truth (it's the resolution record itself, not a
  // notification about it) — suppress the event, emit the submission instead.
  //   (a) rows with a null/blank track_title OR curator_name never enter the
  //       coverage map (the identity key would be ambiguous) — they ALWAYS
  //       emit from their own source, never suppressed, never matched.
  //   (b) a status event matching a resolved submission's identity key is
  //       suppressed; the submission emits in its place, dated date_resolved.
  //   (c) a status event with no matching submission-resolution emits as
  //       before (kind derived from new_status; 'status' for anything else).
  //   (d) exact-duplicate EVENTS (same identity + dayKey(occurred_at) +
  //       status) — e.g. a re-delivered notification — collapse to one marker.
  let pitchSubmittedRows = [];
  try {
    // D5 (2026-09-25 optimize-16 w2pre): fold Daily Playlists re-capture
    // twins so one pitch is one marker (read-only; see _pitch-dedupe.js).
    pitchSubmittedRows = uniquePitchRows(db.prepare(`
      SELECT id, platform_key, track_title, curator_name, playlist_name, date_pitched, release_id, payload_json
       FROM pitch_submissions
       WHERE account_id = ?
         AND date_pitched IS NOT NULL AND date_pitched != ''
         AND date_pitched >= ? AND date_pitched <= ?
    `).all(accountId, sqlWindow.start, sqlWindow.end));
  } catch (_) { pitchSubmittedRows = []; }

  let pitchStatusEventRows = [];
  try {
    // pitch_status_events has no account+occurred_at index in the accepted
    // schema, so its effective date stays on the exact JS predicate below.
    pitchStatusEventRows = db.prepare(`
      SELECT id, platform_key, track_title, curator_name, new_status, occurred_at
        FROM pitch_status_events
       WHERE account_id = ?
    `).all(accountId);
  } catch (_) { pitchStatusEventRows = []; }

  let pitchResolvedRows = [];
  try {
    // NO SQL window predicate on date_resolved: the live DB holds a THIRD date
    // representation here — human-format strings ("Oct 06, 2025") stored when
    // parseDateToISO returned null (write-models/posts.js fallback). Lexical
    // comparison silently rejects them (measured: 58 of 867 lifetime markers
    // lost, read-model audit 2026-08-31). This lane stays on the exact JS
    // _inWindow filter below, like the goals lane. The predicate may return
    // once a migration normalizes date_resolved to ISO.
    // D5: twins folded (accepted beats rejected; earliest resolved date).
    pitchResolvedRows = uniquePitchRows(db.prepare(`
      SELECT id, platform_key, track_title, curator_name, playlist_name, status, date_pitched, date_resolved, release_id, payload_json, feedback
        FROM pitch_submissions
       WHERE account_id = ?
         AND date_resolved IS NOT NULL AND date_resolved != ''
         AND status IN ('accepted', 'rejected')
    `).all(accountId));
  } catch (_) { pitchResolvedRows = []; }

  // Resolution rows outside the requested window are still needed to
  // suppress an in-window notification for the same resolution. Keep that
  // cross-source deduplication in memory, but make the windowed result query
  // above indexable on date_resolved.
  let pitchResolutionIdentityRows = [];
  try {
    pitchResolutionIdentityRows = db.prepare(`
      SELECT platform_key, track_title, curator_name, status
        FROM pitch_submissions
       WHERE account_id = ?
         AND date_resolved IS NOT NULL AND date_resolved != ''
         AND status IN ('accepted', 'rejected')
    `).all(accountId);
  } catch (_) { pitchResolutionIdentityRows = []; }

  // Identity key for matching an event to a submission-resolution — rule (a):
  // a null/blank track_title or curator_name yields no key (never matchable),
  // so those rows always emit from their own source, never suppressed.
  // D5: the curator part is curatorKey() (tier line dropped, case-folded) so
  // an event spelled "X" still matches a submission spelled "X\nStandard".
  function _pitchIdentityKey(platformKey, trackTitle, curatorName, status) {
    if (!trackTitle || !curatorName || !curatorKey(curatorName)) return null;
    return `${platformKey} ${trackTitle} ${curatorKey(curatorName)} ${status}`;
  }

  // Map of matchable submission-resolutions, keyed by identity → row. A
  // status event whose key is present here is SUPPRESSED (rule b); the
  // submission itself emits instead (below, from pitchResolvedRows directly —
  // every resolved row emits exactly once regardless of matchability).
  const resolvedByKey = new Map();
  for (const row of pitchResolutionIdentityRows) {
    const key = _pitchIdentityKey(row.platform_key, row.track_title, row.curator_name, row.status);
    if (key) resolvedByKey.set(key, row);
  }

  const pitching = [];
  for (const row of pitchSubmittedRows) {
    if (!_inWindow(row.date_pitched, startMs, endMs)) continue;
    const day = _dayKey(row.date_pitched);
    _bump(eventsByDay, day, 'pitching');
    pitching.push({
      id: `submitted:${row.id}`,
      kind: 'submitted',
      date: row.date_pitched,
      platform: row.platform_key,
      trackTitle: row.track_title || null,
      curator: row.curator_name || null,
    });
  }

  // (d) collapse exact-duplicate events (same identity + day + status) to one
  // marker BEFORE matching/emitting — a re-delivered notification must never
  // produce two markers on the same day.
  const seenEventDayKeys = new Set();
  for (const row of pitchStatusEventRows) {
    const kind = row.new_status === 'accepted' ? 'accepted'
      : row.new_status === 'rejected' ? 'rejected'
      : 'status';
    const day = _dayKey(row.occurred_at);
    // D5: curatorKey() so the doubled re-capture events collapse too.
    const dupKey = `${row.platform_key} ${row.track_title} ${curatorKey(row.curator_name)} ${day} ${kind}`;
    if (seenEventDayKeys.has(dupKey)) continue;
    seenEventDayKeys.add(dupKey);

    // (b) suppress this event when a matching submission-resolution exists —
    // the submission (below) emits in its place, dated date_resolved.
    const matchKey = _pitchIdentityKey(row.platform_key, row.track_title, row.curator_name, row.new_status);
    if (matchKey && resolvedByKey.has(matchKey)) continue;

    // (c) no matching submission-resolution — emit the event as before.
    if (!_inWindow(row.occurred_at, startMs, endMs)) continue;
    _bump(eventsByDay, day, 'pitching');
    pitching.push({
      id: `event:${row.id}`,
      kind,
      date: row.occurred_at,
      platform: row.platform_key,
      trackTitle: row.track_title || null,
      curator: row.curator_name || null,
    });
  }

  // Every resolved submission emits ONCE on its own date_resolved — whether or
  // not it was matchable/suppressing an event above. A matched row's event
  // was suppressed by rule (b) so this is its only emission; an unmatched row
  // (rule a, or simply no corresponding event was ever recorded) was never
  // covered in the first place, so this is its (only) emission either way —
  // no separate "fallback" pass is needed, unlike the prior implementation.
  for (const row of pitchResolvedRows) {
    if (!_inWindow(row.date_resolved, startMs, endMs)) continue;
    const day = _dayKey(row.date_resolved);
    _bump(eventsByDay, day, 'pitching');
    pitching.push({
      id: `resolved:${row.id}`,
      kind: row.status === 'accepted' ? 'accepted' : 'rejected',
      date: row.date_resolved,
      platform: row.platform_key,
      trackTitle: row.track_title || null,
      curator: row.curator_name || null,
    });
  }
  pitching.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  // Guarded like the sibling data queries: this table arrives by migration,
  // and an existence probe must degrade (lane-honest empty), never throw.
  let hasPitchSubmission = null;
  try {
    hasPitchSubmission = db.prepare(`
      SELECT 1 FROM pitch_submissions
       WHERE account_id = ? AND date_pitched IS NOT NULL AND date_pitched != ''
       LIMIT 1
    `).get(accountId);
  } catch (_) { hasPitchSubmission = null; }
  if (pitchSubmittedRows.length || hasPitchSubmission || pitchStatusEventRows.length || pitchResolvedRows.length || pitchResolutionIdentityRows.length) {
    basedOn.push('pitching');
  }

  // ── Milestones lane ────────────────────────────────────────────────────
  const milestoneRows = db.prepare(`
    SELECT id, milestone_date, label
      FROM milestones
     WHERE account_id = ?
       AND milestone_date >= ?
       AND milestone_date <= ?
     ORDER BY milestone_date ASC
  `).all(accountId, sqlWindow.start, sqlWindow.end);

  const milestones = [];
  for (const row of milestoneRows) {
    if (!_inWindow(row.milestone_date, startMs, endMs)) continue;
    const day = _dayKey(row.milestone_date);
    _bump(eventsByDay, day, 'milestones');
    milestones.push({
      id: row.id,
      date: row.milestone_date,
      label: row.label,
    });
  }
  const hasMilestones = db.prepare(`
    SELECT 1 FROM milestones WHERE account_id = ? LIMIT 1
  `).get(accountId);
  if (milestoneRows.length || hasMilestones) basedOn.push('milestones');

  // ── Imports lane ───────────────────────────────────────────────────────
  // One row per import/scrape-run DAY-event (not per raw run) — the brief's
  // "keep it cheap" constraint. We bucket both stream_imports (CSV/passive
  // import batches) and scrape_runs (live scraper sessions) by (day, service/
  // platform, kind) so a busy scraping day collapses to one marker per source
  // instead of dozens of raw run rows flooding the lane.
  // stream_imports only ever holds COMMITTED imports — every row is written
  // by insertStreamImport() at the end of a successful commit (see
  // electron/csv-import/index.js, electron/youtube/analytics-client.js, and
  // electron/v2/ingest/releases-mirror.js), never a preview/in-progress row —
  // so every row here is safe to surface as a real "imported on this day" event.
  let importRows = [];
  try {
    importRows = db.prepare(`
      SELECT id, service, created_at
       FROM stream_imports
       WHERE account_id = ?
         AND created_at >= ? AND created_at <= ?
    `).all(accountId, sqlWindow.start, sqlWindow.end);
  } catch (_) { importRows = []; }

  let scrapeRows = [];
  try {
    scrapeRows = db.prepare(`
      SELECT id, platform_key, base_platform, status, started_at
       FROM scrape_runs
       WHERE account_id = ?
         AND status = 'success'
         AND started_at >= ? AND started_at <= ?
    `).all(accountId, sqlWindow.start, sqlWindow.end);
  } catch (_) { scrapeRows = []; }

  const importDayBuckets = new Map(); // key: day|kind|service -> {id, date, kind, service}
  for (const row of importRows) {
    if (!_inWindow(row.created_at, startMs, endMs)) continue;
    const day = _dayKey(row.created_at);
    if (!day) continue;
    const key = `${day} csv ${row.service}`;
    if (!importDayBuckets.has(key)) {
      importDayBuckets.set(key, {
        id: `import:${day}:${row.service}`,
        date: day,
        kind: 'csv',
        service: row.service,
        provenance: 'stream_imports',
      });
    }
  }
  for (const row of scrapeRows) {
    if (!_inWindow(row.started_at, startMs, endMs)) continue;
    const day = _dayKey(row.started_at);
    if (!day) continue;
    const service = row.base_platform || row.platform_key || 'unknown';
    const key = `${day} scrape ${service}`;
    if (!importDayBuckets.has(key)) {
      importDayBuckets.set(key, {
        id: `scrape:${day}:${service}`,
        date: day,
        kind: 'scrape',
        platform: service,
        provenance: 'scrape_runs',
      });
    }
  }
  // id tiebreak keeps same-day marker order deterministic regardless of SQL
  // row order (windowed vs lifetime queries returned different orders). ids
  // are unique on both kinds and sort csv ("import:") before "scrape:".
  const imports = Array.from(importDayBuckets.values()).sort((a, b) =>
    (a.date < b.date ? -1 : a.date > b.date ? 1
      : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const ev of imports) _bump(eventsByDay, ev.date, 'imports');
  // Guarded like the sibling data queries (migration-provided tables).
  let hasImports = null;
  try {
    hasImports = db.prepare(`
      SELECT 1 FROM stream_imports WHERE account_id = ? LIMIT 1
    `).get(accountId);
  } catch (_) { hasImports = null; }
  let hasSuccessfulScrape = null;
  try {
    hasSuccessfulScrape = db.prepare(`
      SELECT 1 FROM scrape_runs WHERE account_id = ? AND status = 'success' LIMIT 1
    `).get(accountId);
  } catch (_) { hasSuccessfulScrape = null; }
  if (importRows.length || hasImports || scrapeRows.length || hasSuccessfulScrape) basedOn.push('imports');

  // ── Goals lane ─────────────────────────────────────────────────────────
  // window_anchor is the first-window start (cadence) OR the fixed deadline
  // (placement/metric) — see migration 029's header. We surface it as-is (the
  // "date" the goal lane pins to); live progress computation is a Goals-
  // surface concern and is NOT re-derived here (pure composition / thin RM).
  const goalRows = db.prepare(`
    SELECT id, window_anchor, title, type, status
      FROM goals
     WHERE account_id = ?
       AND status IN ('active', 'achieved')
  `).all(accountId);

  // goals.window_anchor has no account+date index in the accepted schema;
  // keep this effective-date lane in JS rather than adding a non-sargable
  // expression or pretending the status index makes the date seekable.

  const goals = [];
  for (const row of goalRows) {
    if (!_inWindow(row.window_anchor, startMs, endMs)) continue;
    const day = _dayKey(row.window_anchor);
    _bump(eventsByDay, day, 'goals');
    goals.push({
      id: row.id,
      date: row.window_anchor,
      title: row.title,
      type: row.type,
      status: row.status,
    });
  }
  const hasGoals = db.prepare(`
    SELECT 1 FROM goals
     WHERE account_id = ? AND status IN ('active', 'achieved')
     LIMIT 1
  `).get(accountId);
  if (goalRows.length || hasGoals) basedOn.push('goals');

  // Finalize eventsByDay: fold the accumulated _likes/_comments into an
  // honest engagementTotal (null when no post that day carried a non-null
  // likes/comments value — never a fabricated 0 day; matches calendar
  // adapter's dayMetricRaw()/buildDayHeat() convention), then strip internal
  // scratch fields.
  const finalEventsByDay = {};
  for (const [day, bucket] of Object.entries(eventsByDay)) {
    finalEventsByDay[day] = {
      counts: bucket.counts,
      engagementTotal: bucket._hasEngagement ? (bucket._likes + bucket._comments) : null,
    };
  }

  return {
    window: { startIso, endIso },
    lanes: { posts, releases, pitching, milestones, imports, goals },
    eventsByDay: finalEventsByDay,
    honesty: {
      basedOn,
      windowClamped: false,
    },
  };
}

module.exports = { loadTimeline, EMPTY };
