'use strict';

// D18 corrections seam: daily_snapshots is read RAW here by design — MIN/MAX date and COUNT of the unwindowed history (allow-list: tests/opt-b5b-corrected-everywhere.test.js).

const { snapshotsFrom, correctedCol, isCorrected } = require('./_effective-snapshots'); // 1.6 B5 corrections seam
const { IMPORT_PROVENANCE } = require('../import/history/preview'); // FU-IMPORT F3 (see _followerSource)

const { tryDb } = require('../db/helpers/db-safe');
const { getBasePlatform } = require('../db/helpers/platform');
const { resolvePersonaPlatformKeys } = require('./_persona-scope');
// DEEP-055: single source of truth for the date helpers (was a local copy with a
// setUTCDate mutation that diverged from trends-hub's ms-arithmetic on edge cases).
// Keep the local _isoDateNDaysBefore name so the rest of this file is unchanged.
// 2026-09-27 optimize-16 D13: Central "today" (display default).
const { isoDateNDaysBefore: _isoDateNDaysBefore, DAY_MS, centralTodayKey } = require('./_date-utils');

const EMPTY = Object.freeze({
  artist: null,
  rangeStart: null,
  rangeEnd: null,
  snapshotCount: 0,
  earliestSnapshotDate: null,
  platforms: [],
});


function _todayIsoDate() {
  return centralTodayKey(); // 2026-09-27 optimize-16 D13
}

// Streaming bases report audience as monthly listeners, not followers. Their
// `followers` column is frequently 0 or absent (the actor omits it), which is a
// DIFFERENT, smaller number than monthly_listeners — plotting it (and worse,
// plotting a 0 on a day the actor omitted followers) produces the impossible
// V-shaped dive-and-recover. So for streaming bases we never source the series
// from followers; we use monthly_listeners (then listeners). `_d_\d+` compound
// suffixes are already stripped into base_platform upstream.
// NOTE: SoundCloud is deliberately NOT here — its scraper reports audience as
// `followers` (never monthly_listeners), so it belongs on the social/follower
// path. Apple Music is forward-looking (not yet a scraped platform).
// Pandora is a LISTENER base: the Pandora artist-metrics CSV import writes
// `listeners` (+ artist-level streams) and leaves followers/monthly_listeners
// null, so it must route through the listener-value branch, not be charted as a
// follower. (Its per-release streams live separately in release_metric_points.)
// Canonical list shared with the dashboard + workspace reach models: the
// platform registry's isForArtistsService (1.9 Plan E N3), so a new streaming
// platform is added in one place. Trends keeps its own
// _seriesValue below (it skips non-positive streaming readings, unlike reach).
const { isForArtistsService } = require('./presentation/platform-registry');

// Pick the charted value for a snapshot row by its BASE platform.
//   - streaming base → monthly_listeners, then listeners. A 0/absent followers
//     is NOT a fake data point: if neither listener metric is present the row
//     yields null (skipped) rather than a spurious 0. For streaming bases a
//     monthly_listeners (or listeners) of 0 or negative is NEVER a real
//     measurement — it's a failed/omitted scrape that fabricated a 0 (the old
//     `|| 0` coercion). We treat non-positive as missing so those stored 0 rows
//     (already in users' live DBs, un-migratable) are skipped instead of
//     charting the impossible V-shaped dive-and-recover.
//   - social base   → followers (a genuine 0 is preserved — presence, not
//     truthiness), then monthly_listeners, then listeners so a DOM-only follower
//     value (legacy rows where followers landed in a secondary column) still
//     charts instead of dropping the platform.
// Returns a finite number or null (caller skips null).
function _seriesValue(row) {
  const base = getBasePlatform(row.base_platform || '');
  const isStreaming = isForArtistsService(base);
  if (isStreaming) {
    // Only a strictly-positive listener metric is a real reading; 0/negative is
    // a failed-scrape fabrication, so fall through (then skip) rather than chart it.
    if (row.monthly_listeners != null) {
      const ml = Number(row.monthly_listeners);
      if (ml > 0) return ml;
    }
    if (row.listeners != null) {
      const l = Number(row.listeners);
      if (l > 0) return l;
    }
    return null;
  }
  if (row.followers != null) return Number(row.followers);
  if (row.monthly_listeners != null) return Number(row.monthly_listeners);
  if (row.listeners != null) return Number(row.listeners);
  return null;
}

// Genuine FOLLOWER count for a row, base-aware. This is the value the "Followers"
// metric should chart — distinct from the listener count `_seriesValue` returns
// for streaming bases.
//   - streaming base → the followers column is frequently a fabricated 0 / omitted
//     by the actor, so a non-positive value is treated as missing (same dropout
//     reasoning as listeners). Spotify is the one streaming base that captures a
//     REAL artist follower count, so a positive value charts; Pandora/Apple/Amazon
//     have no follower data and yield null (they won't appear under Followers).
//   - social base → presence, not truthiness (a genuine 0 is a real reading).
// Returns a finite number or null.
function _followerValue(row, isStreaming) {
  if (row.followers == null) return null;
  const f = Number(row.followers);
  if (isStreaming) return f > 0 ? f : null;
  return f;
}

// S9 U6 A: per-point provenance tier for followerSeries. Passes the raw
// daily_snapshots.followers_source value straight through — 'graph'|'exact'|
// 'manual'|'rounded'|null. Deliberately NOT ranked/defaulted here (unlike
// trends-hub-read-model.js's _followerSourceRank, which maps a legacy/NULL
// row to 'rounded' for its best-tier FILTERING logic) — this is a plain data
// field for the point, so an untyped row stays null, the honest "unknown",
// rather than being coerced into a tier that was never actually recorded.
function _followerSource(row) {
  if (row && row.imported) return 'imported';
  return typeof row.followers_source === 'string' ? row.followers_source : null;
}

// FU-IMPORT F3: the history import stores a K/M figure (or a fraction) as a whole
// number and records which metrics it only knew rounded in payload_json.rounded
// (IMPORT_PROVENANCE.approxSeamSql, read as `approx_metrics` next to snapshotsFrom
// on the same alias; a corrected cell is a typed exact value and never listed).
// FU-IMPORT rev 1 (critic C2): EVERY imported follower point carries source
// 'imported' — its own source family in audienceChange and the renderer twin
// (sameSourceSpan), so a captured reading is never measured against a file's
// figure on any screen that reads this series (Explore's 90-day change, the
// report summary), not only the dashboard. The rounding rides as `approx: true`
// (follower and listener points alike), never as source 'rounded': a rounded
// import and a rounded capture would otherwise share a family and be differenced.
// (The imported row's own followers_source stays NULL, so the 039 guard still
// ranks it below every capture.)
// `imported` rows (IMPORT_PROVENANCE.importedSql) never move lastScrapedAt: a file
// is not a capture, and its noon stamp is the day it describes, not when it ran.
const _APPROX_SQL = IMPORT_PROVENANCE.approxSeamSql;
function _approx(row, metric) {
  const list = row && typeof row.approx_metrics === 'string' ? row.approx_metrics.split(',') : null;
  return !!list && list.includes(metric);
}
function _listenerApprox(row) {
  if (row.monthly_listeners != null && Number(row.monthly_listeners) > 0) return _approx(row, 'monthly_listeners');
  return _approx(row, 'listeners');
}

// LISTENER metric for a row (monthly_listeners, then listeners), strictly
// positive — a 0/negative is a failed-scrape fabrication, never a real reading.
// Base-agnostic: SoundCloud reports audience as followers and has no listener
// columns, so it naturally yields null (won't appear under Monthly listeners).
function _listenerValue(row) {
  if (row.monthly_listeners != null) {
    const ml = Number(row.monthly_listeners);
    if (ml > 0) return ml;
  }
  if (row.listeners != null) {
    const l = Number(row.listeners);
    if (l > 0) return l;
  }
  return null;
}

// Build a series stats object from an ascending [{date,value}] raw-points array:
// despike, then compute currentValue/firstValue/changePct with the SAME formula
// the read model has always used. Returns null when there's nothing left to chart
// (empty input or every point despiked away) so callers render an honest empty
// state rather than a fabricated point.
function _seriesFromPoints(rawPoints) {
  if (!Array.isArray(rawPoints) || rawPoints.length === 0) return null;
  const points = _despikePoints(rawPoints);
  if (points.length === 0) return null;
  const currentValue = points[points.length - 1].value;
  const firstValue = points[0].value;
  let changePct = null;
  if (points.length >= 2 && firstValue > 0) {
    changePct = Math.round(((currentValue - firstValue) / firstValue) * 1000) / 10;
  }
  return { currentValue, firstValue, changePct, points };
}

// Assemble one platforms[] entry from a collected bucket (primary/follower/
// listener raw-point arrays) and optional account_platforms meta (null for a
// disabled-but-historical platform). The back-compat top-level fields
// (currentValue/firstValue/changePct/points) mirror the PRIMARY series exactly as
// before — so every existing consumer is byte-for-byte unchanged — falling back to
// whichever explicit series exists only when a platform has follower/listener
// data but no primary (e.g. Spotify with real followers but no listeners, which
// the old code dropped entirely). Returns null when the platform has no real data.
function _buildPlatformEntry(platformKey, bucket, meta) {
  const primary = _seriesFromPoints(bucket.primary);
  const followerSeries = _seriesFromPoints(bucket.follower);
  const listenerSeries = _seriesFromPoints(bucket.listener);
  const back = primary || followerSeries || listenerSeries;
  if (!back) return null;
  // DEEP-052: surface the freshness of this platform's series — the latest
  // scraped_at observed for the platform plus the date of the last charted point
  // — as DATA ONLY. The Trends adapter (S2) computes the "last data <date> / X
  // days stale" annotation from these; we never alter the plotted numbers.
  const lastPoint = back.points.length ? back.points[back.points.length - 1] : null;
  return {
    platformKey,
    basePlatform: (meta && meta.base_platform) || bucket.basePlatform || null,
    label: (meta && meta.label) || null,
    username: (meta && meta.username) || null,
    profileUrl: (meta && meta.profile_url) || null,
    currentValue: back.currentValue,
    firstValue: back.firstValue,
    changePct: back.changePct,
    points: back.points,
    // Explicit per-metric series so the Trends view can chart real followers and
    // real listeners separately instead of conflating them under one label.
    followerSeries,
    listenerSeries,
    // Freshness (DEEP-052): lastScrapedAt = MAX(scraped_at) across this
    // platform's snapshots in-window; lastDataDate = the snapshot_date of the
    // last charted (despiked) point. Both null when unknown.
    lastScrapedAt: bucket.lastScrapedAt || null,
    lastDataDate: lastPoint ? lastPoint.date : null,
  };
}

// Repair isolated outlier spikes in a date-sorted points series. A single
// capture that jumps far above (or below — including a fabricated 0 dropout)
// TWO reference readings that agree with each other is virtually always a bad
// scrape/import: a real audience metric doesn't roughly triple, or crash to
// zero, and revert in one reading. We DROP that point so the chart connects the
// good readings directly rather than drawing an implausible spike/dive.
// Deliberately conservative: the two reference points must be positive and sit
// within NEIGHBOR_TOL of each other (a spike, not a step or ramp), so genuine
// step-changes and sustained ramps are never touched.
//   - INTERIOR points are judged against their immediate neighbours.
//   - The LAST point is judged against the two preceding points (when those
//     agree and were themselves kept) — without this a bad FINAL scrape, which
//     has no right-neighbour, would survive and drive currentValue/changePct.
//   - The first point is always kept (no left context to judge it).
const SPIKE_FACTOR = 3;
const NEIGHBOR_TOL = 0.35;

// Is `cur` an outlier against two reference readings `a` and `b`? Only when a/b
// are positive and agree; then cur is flagged if it towers a factor above both
// or sits a factor below both (cur === 0 — a failed-scrape dropout — counts).
function _isSpike(cur, a, b) {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  if (!(lo > 0 && hi <= lo * (1 + NEIGHBOR_TOL))) return false;
  return cur >= hi * SPIKE_FACTOR || (cur >= 0 && cur * SPIKE_FACTOR <= lo);
}

function _despikePoints(points) {
  if (!Array.isArray(points) || points.length < 3) return points;
  const n = points.length;
  const keep = new Array(n).fill(true);
  // Interior points vs their immediate neighbours (judged against the original
  // series, matching the previous behaviour).
  for (let i = 1; i < n - 1; i += 1) {
    if (_isSpike(points[i].value, points[i - 1].value, points[i + 1].value)) keep[i] = false;
  }
  // Last point vs the two before it — only when both were kept (don't extrapolate
  // from a reading we just judged bad) and they agree.
  if (keep[n - 2] && keep[n - 3] &&
      _isSpike(points[n - 1].value, points[n - 2].value, points[n - 3].value)) {
    keep[n - 1] = false;
  }
  return points.filter((_, i) => keep[i]);
}

function _normalizeRangeDays(value) {
  if (value === null || value === undefined) return 90;
  if (value === 'all' || value === 0 || value === '0') return 0;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 90;
  return Math.floor(n);
}

// Fetch per-platform snapshot series for a date window [windowStart, windowEnd].
// Returns { [platformKey]: { primary:[], follower:[], listener:[], basePlatform } }
// using the same _seriesValue/_followerValue/_listenerValue helpers as the primary
// window fetch. Skips rows where all three metrics are null (no data = skip, not 0).
// windowStart is inclusive; windowEnd is exclusive (the PRIOR period ends one day
// before the primary rangeStart). The query is bounded by account_id + the persona
// clause + the date range.
function _fetchWindowPoints(db, accountId, personaKeys, windowStart, windowEnd) {
  const personaKeySet = personaKeys ? new Set(personaKeys) : null;
  function _clause(alias) {
    if (!personaKeySet) return { sql: '', params: [] };
    if (personaKeys.length === 0) return { sql: ' AND 1 = 0', params: [] };
    const ph = personaKeys.map(() => '?').join(',');
    return { sql: ` AND ${alias}.platform_key IN (${ph})`, params: personaKeys.slice() };
  }
  const clause = _clause('daily_snapshots');
  const sql = `
    SELECT platform_key, base_platform, snapshot_date, followers, monthly_listeners, listeners, followers_source,
           ${correctedCol(db)} AS corrected_metrics,
           ${_APPROX_SQL(db, 'daily_snapshots')} AS approx_metrics,
           ${IMPORT_PROVENANCE.importedSql('daily_snapshots')} AS imported
      FROM ${snapshotsFrom(db)}
     WHERE account_id = ?${clause.sql}
       AND snapshot_date >= ? AND snapshot_date < ?
     ORDER BY platform_key, snapshot_date ASC`;
  const rows = db.prepare(sql).all(accountId, ...clause.params, windowStart, windowEnd);
  const out = {};
  for (const row of rows) {
    const base = getBasePlatform(row.base_platform || '');
    const isStreaming = isForArtistsService(base);
    const pv = _seriesValue(row);
    const fv = _followerValue(row, isStreaming);
    const lv = _listenerValue(row);
    if (pv === null && fv === null && lv === null) continue;
    let bucket = out[row.platform_key];
    if (!bucket) {
      bucket = out[row.platform_key] = {
        basePlatform: row.base_platform,
        primary: [],
        follower: [],
        listener: [],
      };
    }
    if (pv !== null) bucket.primary.push({ date: row.snapshot_date, value: pv });
    // S9 U6 A: followerSeries points carry a `source` tier alongside value —
    // primary points are unaffected (existing shape pinned). A listener point
    // carries `source: 'imported'` ONLY when a file wrote it (FU-IMPORT rev 2, H1:
    // a captured gauge has no source key, matching the dashboard rule), so a
    // change never measures a captured reading against a file's figure.
    if (fv !== null) bucket.follower.push({ date: row.snapshot_date, value: fv, source: _followerSource(row), ...(isCorrected(row, 'followers') ? { corrected: true } : {}), ...(_approx(row, 'followers') ? { approx: true } : {}) });
    if (lv !== null) bucket.listener.push({ date: row.snapshot_date, value: lv, ...(row.imported ? { source: 'imported' } : {}), ...(_listenerApprox(row) ? { approx: true } : {}) });
  }
  return out;
}

function loadTrends(accountId, opts = {}) {
  const db = tryDb();
  if (!db) return { ...EMPTY };

  const account = db.prepare(
    'SELECT id, name FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return { ...EMPTY };

  // Persona scope. null = no filter (today's artist-total behavior, byte-for-byte).
  // A real persona resolves to its enabled platform_keys; an unknown one falls
  // back to null (artist total). We scope on concrete platform_key only.
  const personaKeys = resolvePersonaPlatformKeys(db, accountId, opts.personaId);
  const personaKeySet = personaKeys ? new Set(personaKeys) : null;

  const allPlatformRows = db.prepare(`
    SELECT platform_key, base_platform, label, username, profile_url
      FROM account_platforms
     WHERE account_id = ? AND enabled = 1
     ORDER BY base_platform, platform_key
  `).all(accountId);
  const platformRows = personaKeySet
    ? allPlatformRows.filter(r => personaKeySet.has(r.platform_key))
    : allPlatformRows;

  const platformMetaByKey = {};
  for (const row of platformRows) platformMetaByKey[row.platform_key] = row;

  // SQL fragment + params that scope a daily_snapshots query by the persona's
  // platform_keys. When no persona is active the clause is empty and params are
  // unchanged so the query text/bindings are byte-for-byte identical to before.
  // An active persona with zero platforms yields `AND 1 = 0`, an honest empty
  // set (never the artist total). Uses the table alias the query employs.
  function _snapPersonaClause(alias) {
    if (!personaKeySet) return { sql: '', params: [] };
    if (personaKeys.length === 0) return { sql: ' AND 1 = 0', params: [] };
    const ph = personaKeys.map(() => '?').join(',');
    return { sql: ` AND ${alias}.platform_key IN (${ph})`, params: personaKeys.slice() };
  }

  // Anchor the range on the latest snapshot date so an imported or slightly
  // stale workspace doesn't show an empty chart just because no snapshots fall
  // within the last N wall-clock days. When a persona is active the anchor /
  // earliest / count derive from that persona's snapshots only, so the chart
  // reflects the persona's own history rather than the artist's.
  //
  // S3 F1: opts.endIso is an OPTIONAL explicit anchor override (a caller-
  // supplied ISO date, e.g. a Timeline window's end) used INSTEAD OF
  // MAX(snapshot_date) as the range end. Absent (the default for every
  // existing caller — classic trends, briefing, correlation, Explore) this is
  // byte-identical to before: latestDate still comes from MAX(snapshot_date)
  // and no upper bound is applied to the snapshot query. earliestDate/
  // snapshotCount always reflect the ACCOUNT'S TOTAL history (unwindowed),
  // per the existing "snapshotCount is total, not just in-range" contract.
  const anchorClause = _snapPersonaClause('daily_snapshots');
  const latestRow = db.prepare(
    `SELECT MAX(snapshot_date) AS d, MIN(snapshot_date) AS e, COUNT(*) AS n
       FROM daily_snapshots WHERE account_id = ?${anchorClause.sql}`
  ).get(accountId, ...anchorClause.params);
  const naturalLatestDate = (latestRow && latestRow.d) || _todayIsoDate();
  const endIsoOverride = typeof opts.endIso === 'string' && /^\d{4}-\d{2}-\d{2}/.test(opts.endIso)
    ? opts.endIso.slice(0, 10)
    : null;
  // An override past the account's real latest snapshot is clamped down to it
  // — never invent a window end with no data behind it.
  const latestDate = endIsoOverride && endIsoOverride < naturalLatestDate ? endIsoOverride : naturalLatestDate;
  const earliestDate = (latestRow && latestRow.e) || null;
  const rangeDays = _normalizeRangeDays(opts.rangeDays);
  const rangeStart = rangeDays > 0 ? _isoDateNDaysBefore(latestDate, rangeDays) : null;

  const snapClause = _snapPersonaClause('daily_snapshots');
  const sqlBase = `
    SELECT platform_key, base_platform, snapshot_date, scraped_at, followers, monthly_listeners, listeners, followers_source,
           ${correctedCol(db)} AS corrected_metrics,
           ${_APPROX_SQL(db, 'daily_snapshots')} AS approx_metrics,
           ${IMPORT_PROVENANCE.importedSql('daily_snapshots')} AS imported
      FROM ${snapshotsFrom(db)}
     WHERE account_id = ?${snapClause.sql}`;
  // Upper bound only applies when an explicit endIso anchor is in effect (a
  // windowed caller); the default (no endIso) keeps the original unbounded-
  // above query so every existing caller's SQL/params stay untouched.
  const upperBoundSql = endIsoOverride ? ' AND snapshot_date <= ?' : '';
  const sql = rangeStart
    ? `${sqlBase} AND snapshot_date >= ?${upperBoundSql} ORDER BY platform_key, snapshot_date ASC`
    : `${sqlBase}${upperBoundSql} ORDER BY platform_key, snapshot_date ASC`;
  const upperBoundParams = endIsoOverride ? [latestDate] : [];
  const snapRows = rangeStart
    ? db.prepare(sql).all(accountId, ...snapClause.params, rangeStart, ...upperBoundParams)
    : db.prepare(sql).all(accountId, ...snapClause.params, ...upperBoundParams);

  // Collect three ascending raw-point arrays per platform: the PRIMARY series
  // (unchanged `_seriesValue` semantics — back-compat) plus an explicit FOLLOWER
  // and LISTENER series so the view can chart real followers vs real listeners
  // separately. snapRows are ordered (platform_key, snapshot_date ASC), so each
  // array stays ascending.
  const pointsByPlatform = {};
  for (const row of snapRows) {
    const base = getBasePlatform(row.base_platform || '');
    const isStreaming = isForArtistsService(base);
    const pv = _seriesValue(row);
    const fv = _followerValue(row, isStreaming);
    const lv = _listenerValue(row);
    if (pv === null && fv === null && lv === null) continue;
    let bucket = pointsByPlatform[row.platform_key];
    if (!bucket) {
      bucket = pointsByPlatform[row.platform_key] = {
        basePlatform: row.base_platform,
        primary: [],
        follower: [],
        listener: [],
        lastScrapedAt: null,
      };
    }
    // DEEP-052: track the latest scraped_at observed for this platform's
    // in-window snapshots (data only; drives the adapter's staleness annotation).
    if (!row.imported && row.scraped_at != null && (bucket.lastScrapedAt == null || row.scraped_at > bucket.lastScrapedAt)) {
      bucket.lastScrapedAt = row.scraped_at;
    }
    if (pv !== null) bucket.primary.push({ date: row.snapshot_date, value: pv });
    // S9 U6 A: followerSeries points carry a `source` tier alongside value —
    // primary points are unaffected (existing shape pinned). A listener point
    // carries `source: 'imported'` ONLY when a file wrote it (FU-IMPORT rev 2, H1:
    // a captured gauge has no source key, matching the dashboard rule), so a
    // change never measures a captured reading against a file's figure.
    if (fv !== null) bucket.follower.push({ date: row.snapshot_date, value: fv, source: _followerSource(row), ...(isCorrected(row, 'followers') ? { corrected: true } : {}), ...(_approx(row, 'followers') ? { approx: true } : {}) });
    if (lv !== null) bucket.listener.push({ date: row.snapshot_date, value: lv, ...(row.imported ? { source: 'imported' } : {}), ...(_listenerApprox(row) ? { approx: true } : {}) });
  }

  const platforms = [];
  for (const meta of platformRows) {
    const bucket = pointsByPlatform[meta.platform_key];
    if (!bucket) continue;
    const entry = _buildPlatformEntry(meta.platform_key, bucket, meta);
    if (entry) platforms.push(entry);
  }

  // Also surface platforms that have snapshot history but are no longer marked
  // enabled — useful for accounts where someone toggled off a platform after
  // collecting weeks of history. The chart can decide whether to default them
  // off; the data is at least available.
  for (const key of Object.keys(pointsByPlatform)) {
    if (platformMetaByKey[key]) continue;
    const entry = _buildPlatformEntry(key, pointsByPlatform[key], null);
    if (entry) platforms.push(entry);
  }

  // w1f (2026-09-25): exactness evidence from the FULL stored follower
  // series, so a windowed caller (the report summary, the trends adapter) can
  // still mark an untagged display-rounded reading ≈ when the account's
  // exact readings lie outside the window. Read-only; no new collection.
  if (rangeStart || endIsoOverride) {
    const { approxEvidence } = require('./presentation/audience-change');
    const evRows = db.prepare(
      `SELECT platform_key, base_platform, followers, followers_source,
              ${IMPORT_PROVENANCE.importedSql('daily_snapshots')} AS imported
         FROM ${snapshotsFrom(db)} WHERE account_id = ?${snapClause.sql}`
    ).all(accountId, ...snapClause.params);
    const byKey = {};
    for (const row of evRows) {
      const fv = _followerValue(row, isForArtistsService(getBasePlatform(row.base_platform || '')));
      if (fv === null) continue;
      (byKey[row.platform_key] = byKey[row.platform_key] || []).push({ value: fv, source: _followerSource(row) });
    }
    for (const entry of platforms) {
      if (entry.followerSeries && byKey[entry.platformKey]) {
        entry.followerSeries.evidence = approxEvidence(byKey[entry.platformKey]);
      }
    }
  }

  // W4: compare-to window. 'previous-period' shifts back by rangeDays; 'previous-year'
  // shifts back 365 days. The compare window is [compareStart, compareEnd) where
  // compareEnd === rangeStart (the primary window begins where the compare ends).
  // When rangeDays === 0 (all-history), previous-period has no well-defined shift —
  // we skip the compare window (honest empty) rather than fabricating something.
  let comparePlatforms = null;
  const comparePeriod = opts.comparePeriod || null;
  if (comparePeriod && comparePeriod !== 'off' && rangeStart) {
    let shiftDays = 0;
    if (comparePeriod === 'previous-period') shiftDays = rangeDays; // rangeDays > 0 (rangeStart check above)
    else if (comparePeriod === 'previous-year') shiftDays = 365;
    if (shiftDays > 0) {
      const compareEnd = rangeStart; // exclusive upper bound = primary window start
      const compareStart = _isoDateNDaysBefore(compareEnd, shiftDays);
      const comparePoints = _fetchWindowPoints(
        db, accountId, personaKeys, compareStart, compareEnd,
      );
      // Build compare platform entries using the same meta as the primary window.
      const compareEntries = [];
      for (const meta of platformRows) {
        const bucket = comparePoints[meta.platform_key];
        if (!bucket) continue;
        const entry = _buildPlatformEntry(meta.platform_key, bucket, meta);
        if (entry) compareEntries.push(entry);
      }
      // Also surface disabled-but-historical platforms (same as primary).
      for (const key of Object.keys(comparePoints)) {
        if (platformMetaByKey[key]) continue;
        const entry = _buildPlatformEntry(key, comparePoints[key], null);
        if (entry) compareEntries.push(entry);
      }
      // Only set comparePlatforms when there is actual data; honest empty = null.
      comparePlatforms = compareEntries.length > 0 ? compareEntries : null;
    }
  }

  return {
    artist: { id: account.id, name: account.name },
    rangeStart: rangeStart || (platforms.length ? platforms[0].points[0].date : null),
    rangeEnd: latestDate,
    snapshotCount: latestRow ? Number(latestRow.n || 0) : 0,
    earliestSnapshotDate: earliestDate,
    platforms,
    // W4: compare-to series (null when no compare window is active or data is absent).
    comparePlatforms,
  };
}

module.exports = { loadTrends };
