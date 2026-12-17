'use strict';

const { snapshotsFrom, correctedCol } = require('./_effective-snapshots'); // 1.6 B5 corrections seam
// FU-IMPORT import2: a K/M (rounded) imported reading reads ≈, never exact
// (approxSeamSql on the same alias as snapshotsFrom: a corrected cell is exact).
const { IMPORT_PROVENANCE } = require('../import/history/preview');

// Goals read model (the ★ flagship) — GOALS-SPEC.md.
//
// loadGoals(accountId) returns each active/achieved goal enriched with LIVE
// progress computed by computeGoalProgress. The DB stores only the FIRST window
// anchor; the current rolling window is DERIVED from window_unit + today every
// load (auto-advance), so a "3 posts/week" goal evaluates THIS week forever.
//
// HONESTY GATES (the moat — do not skip):
//   * cadence: posts with NULL/empty published_at are EXCLUDED (recency can't be
//     confirmed); a dataGapWarning fires when >10% of the account's social posts
//     are NULL-dated.
//   * metric: latest snapshot >14 days stale → status 'no_data', REFUSE pace
//     (trendSince=null); <3 distinct snapshot dates → 'no_data' "Not enough data".
//   * pace (on_track/behind): linear, shown only after ≥25% of the window elapsed.
//   * placement: anti-nag — never 'behind' before any acceptance lands; show the
//     honest waiting state ('no_data') until one does or the deadline passes.
//   * progress measured as travel from baseline → target for metric goals (never
//     the absolute level), so a goal starting near target shows no misleading ring.
//
// House conventions (mirrored from playlisting/milestones read-models): tryDb()
// guard, frozen EMPTY spread on every early-exit, synchronous parameterized SQL
// only, account-existence + archived_at IS NULL guard.
//
// Marker engine: the content_cadence #tag sub-variant calls the SHARED
// scanPostsForMarker (read-models/_text-match.js) — same function Attribution uses.

const { tryDb } = require('../db/helpers/db-safe');
// 2026-09-27 optimize-16 D13: Central is the one day basis (display default).
const { centralDayKey, centralTodayKey, centralDaySql } = require('./_date-utils');
const { uniquePitchRows } = require('./_pitch-dedupe');
const { scanPostsForMarker } = require('./_text-match');
const { resolvePersonaPlatformKeys } = require('./_persona-scope');
// Spotify/YTM track-catalog rows masquerade as posts (post_type NULL, streams as
// views) — exclude them from cadence so they never inflate a social-content count.
// Single-sourced from _metric-capability (DEEP-059) — no manual '// Mirrors' sync.
const { STREAMING_CATALOG_BASE_PLATFORMS } = require('./_metric-capability');
// 1.9 Plan E task 7 (B9): a metric goal's progress carries the facts of the
// snapshot its current value comes from.
const { sourceFactsForSnapshot, peerLabels } = require('./presentation/source-facts');

// daily_snapshots metric columns a metric_target may track. v1 set = followers |
// monthly_listeners (GOALS-SPEC §1C); 'listeners' included for read symmetry.
// Whitelisted so the column name can be safely interpolated into SQL.
const METRIC_COLUMNS = new Set(['followers', 'monthly_listeners', 'listeners']);

const EMPTY_GOALS = Object.freeze({ goals: Object.freeze([]), capturable: Object.freeze({}), generatedAt: null });

const MONTHS = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

// ── date helpers (UTC-safe; bare 'YYYY-MM-DD') ──────────────────────────────
function _todayISO() { return centralTodayKey(); } // 2026-09-27 optimize-16 D13: Central today
function _dateMsUTC(iso) { return new Date(`${String(iso).slice(0, 10)}T00:00:00Z`).getTime(); }
function _addDaysISO(iso, days) {
  const d = new Date(`${String(iso).slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function _daysBetween(aISO, bISO) {
  return Math.round((_dateMsUTC(bISO) - _dateMsUTC(aISO)) / 86400000);
}
function _clamp01(x) { return x == null || isNaN(x) ? null : Math.max(0, Math.min(1, x)); }

// Two-format loose-date parser (GOALS-SPEC §1B): pitch_submissions.date_resolved
// is free-text — both '2026-02-23' (ISO) and 'Oct 06, 2025' (human) occur live.
// Returns a comparable 'YYYY-MM-DD' or null (undated). Lexicographic comparison on
// 'YYYY-MM-DD' is chronological, so callers can string-compare against window bounds.
function parseLooseDate(s) {
  if (!s || typeof s !== 'string') return null;
  const t = s.trim();
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) {
    const mm = +m[2], dd = +m[3];
    return (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) ? `${m[1]}-${m[2]}-${m[3]}` : null;
  }
  m = t.match(/^([A-Za-z]{3,})\s+(\d{1,2}),\s*(\d{4})$/);
  if (m) {
    const mon = MONTHS[m[1].slice(0, 3).toLowerCase()];
    if (!mon) return null;
    return `${m[3]}-${mon}-${String(+m[2]).padStart(2, '0')}`;
  }
  return null;
}

// Derive the CURRENT window from window_unit + today (auto-advance). Cadence
// windows are rolling (ignore window_anchor for the current window); deadline
// windows run from created_at to window_anchor.
function currentWindow(goal, today) {
  const t = today || _todayISO();
  let windowStart;
  let windowEnd;
  if (goal.windowUnit === 'week') { windowStart = _addDaysISO(t, -6); windowEnd = t; }
  else if (goal.windowUnit === 'month') { windowStart = _addDaysISO(t, -27); windowEnd = t; }
  else { windowStart = goal.createdAt ? (centralDayKey(goal.createdAt) || String(goal.createdAt).slice(0, 10)) : t; windowEnd = goal.windowAnchor; } // D13: created_at's Central day
  const span = Math.max(1, _daysBetween(windowStart, windowEnd));
  const elapsedFrac = Math.max(0, Math.min(1, _daysBetween(windowStart, t) / span));
  return { windowStart, windowEnd, elapsedFrac };
}

// Linear pace verdict — never cries "behind" before ≥25% of the window elapsed.
function paceStatus(matched, target, elapsedFrac) {
  if (matched >= target) return 'achieved';
  if (elapsedFrac < 0.25) return 'on_track';
  return matched >= target * elapsedFrac ? 'on_track' : 'behind';
}

// ── snapshot helpers (metric_target) ────────────────────────────────────────
// FU-IMPORT import2: `, <imported AND rounded> AS approx_hit, <imported> AS imported_hit`
// for metricKey over snapshotsFrom(db) (alias daily_snapshots), or '' on a schema
// with no payload_json (nothing there can be told apart as an import).
function _approxCol(db, metricKey) {
  if (!IMPORT_PROVENANCE.available(db)) return '';
  return `, (CASE WHEN ${IMPORT_PROVENANCE.importedSql('daily_snapshots')}
      AND instr(',' || COALESCE(${IMPORT_PROVENANCE.approxSeamSql(db, 'daily_snapshots')}, '') || ',', ',${metricKey},') > 0
      THEN 1 ELSE 0 END) AS approx_hit,
      (CASE WHEN ${IMPORT_PROVENANCE.importedSql('daily_snapshots')} THEN 1 ELSE 0 END) AS imported_hit,
      (CASE WHEN instr(',' || COALESCE(${correctedCol(db, 'daily_snapshots')}, '') || ',', ',${metricKey},') > 0
      THEN 1 ELSE 0 END) AS corrected_hit`;
}
// `approx` (rounded import, ≈), `imported` (read from a file, not a capture) and
// `corrected` (this metric's cell is the owner's typed correction) — each only
// present when true.
function _provFlags(r) {
  return { ...(r.approx_hit ? { approx: true } : {}), ...(r.imported_hit ? { imported: true } : {}),
    ...(r.corrected_hit ? { corrected: true } : {}) };
}

// The newest snapshot row with a value in metricKey (the raw row: B9 builds
// its source facts from it).
function _latestMetricRow(db, accountId, platform, metricKey) {
  if (!METRIC_COLUMNS.has(metricKey)) return null;
  const row = db.prepare(
    `SELECT snapshot_date, ${metricKey} AS value${_approxCol(db, metricKey)},
            platform_key, scraped_at, followers_source, payload_json
       FROM ${snapshotsFrom(db)}
      WHERE account_id = ? AND platform_key = ? AND ${metricKey} IS NOT NULL
      ORDER BY snapshot_date DESC, scraped_at DESC
      LIMIT 1`
  ).get(accountId, platform);
  return row && row.value != null ? row : null;
}

function latestMetricSnapshot(db, accountId, platform, metricKey) {
  const row = _latestMetricRow(db, accountId, platform, metricKey);
  if (!row) return null;
  return { snapshotDate: row.snapshot_date, value: Number(row.value), ..._provFlags(row) };
}

function _metricSourceFacts(db, row) {
  return sourceFactsForSnapshot({ ...row, imported: !!row.imported_hit }, {
    peerLabel: peerLabels(db), corrected: !!row.corrected_hit, approx: !!row.approx_hit,
  });
}

function _snapshotHistory(db, accountId, platform, metricKey, windowStart) {
  if (!METRIC_COLUMNS.has(metricKey)) return [];
  const rows = db.prepare(
    `SELECT snapshot_date AS date, ${metricKey} AS value${_approxCol(db, metricKey)}
       FROM ${snapshotsFrom(db)}
      WHERE account_id = ? AND platform_key = ? AND ${metricKey} IS NOT NULL
        AND snapshot_date >= ?
      ORDER BY snapshot_date ASC, scraped_at ASC`
  ).all(accountId, platform, windowStart);
  // Collapse to one (latest) value per distinct date.
  const byDate = new Map();
  for (const r of rows) byDate.set(r.date, { value: Number(r.value), ..._provFlags(r) });
  return [...byDate.entries()].map(([date, p]) => ({ date, ...p }));
}

// Fraction of the account's social posts (catalog-excluded, not deleted) with a
// NULL/empty published_at — drives the cadence dataGapWarning.
function _fracNullPublished(db, accountId) {
  const cat = [...STREAMING_CATALOG_BASE_PLATFORMS];
  const ph = cat.map(() => '?').join(',');
  const total = db.prepare(
    `SELECT COUNT(*) c FROM posts WHERE account_id=? AND deleted_at IS NULL AND base_platform NOT IN (${ph})`
  ).get(accountId, ...cat).c;
  if (!total) return 0;
  const nulls = db.prepare(
    `SELECT COUNT(*) c FROM posts WHERE account_id=? AND deleted_at IS NULL AND base_platform NOT IN (${ph})
       AND (published_at IS NULL OR published_at = '')`
  ).get(accountId, ...cat).c;
  return nulls / total;
}

function _pctStr(frac) { return `${Math.round(frac * 1000) / 10}%`; }

function noDataResult(base, reasonText) {
  return {
    ...base,
    matched: null,
    pct: null,
    status: 'no_data',
    dataGapWarning: reasonText || null,
    contributingItems: null,
    trendSince: null,
    lastDataAt: null,
  };
}

// ── content_cadence ──────────────────────────────────────────────────────────
function _progressCadence(db, goal, win, personaKeys) {
  const { windowStart, windowEnd, elapsedFrac } = win;
  const platform = goal.platform || null;
  const marker = goal.marker || null;

  let items;
  if (marker) {
    // #tag sub-variant: the SHARED engine finds caption matches account-wide; we
    // window/platform/persona/catalog-filter the hits here (NULL published excluded).
    const hits = scanPostsForMarker(db, goal.accountId, marker, { matchType: 'exact' });
    items = hits.filter((h) => {
      if (!h.publishedAt) return false;
      const d = centralDayKey(h.publishedAt) || String(h.publishedAt).slice(0, 10); // D13 Central day
      if (d < windowStart || d > windowEnd) return false;
      if (STREAMING_CATALOG_BASE_PLATFORMS.has(h.basePlatform)) return false;
      if (platform && h.platformKey !== platform && h.basePlatform !== platform) return false;
      if (personaKeys && personaKeys.length && !personaKeys.includes(h.platformKey)) return false;
      return true;
    }).map((h) => ({ kind: 'post', id: h.postId, publishedAt: h.publishedAt, platformKey: h.platformKey, caption: h.caption }));
  } else {
    const cat = [...STREAMING_CATALOG_BASE_PLATFORMS];
    const catPh = cat.map(() => '?').join(',');
    const params = [goal.accountId, ...cat, windowStart, windowEnd];
    let platformClause = '';
    if (platform) { platformClause = ' AND (platform_key = ? OR base_platform = ?)'; params.push(platform, platform); }
    let personaClause = '';
    if (personaKeys && personaKeys.length) {
      personaClause = ` AND platform_key IN (${personaKeys.map(() => '?').join(',')})`;
      params.push(...personaKeys);
    }
    const pubDay = centralDaySql(db, 'published_at'); // 2026-09-27 optimize-16 D13
    const rows = db.prepare(
      `SELECT id, published_at, platform_key, caption, url FROM posts
        WHERE account_id = ? AND deleted_at IS NULL AND base_platform NOT IN (${catPh})
          AND published_at IS NOT NULL AND published_at != ''
          AND ${pubDay} >= ? AND ${pubDay} <= ?${platformClause}${personaClause}
        ORDER BY published_at DESC`
    ).all(...params);
    items = rows.map((r) => ({ kind: 'post', id: r.id, publishedAt: r.published_at, platformKey: r.platform_key, caption: r.caption, permalink: r.url || null }));
  }

  const matched = items.length;
  const nullFrac = _fracNullPublished(db, goal.accountId);
  const lastDataAt = items.reduce((mx, it) => (it.publishedAt && (!mx || it.publishedAt > mx) ? it.publishedAt : mx), null);
  return {
    matched,
    pct: _clamp01(matched / goal.target),
    status: paceStatus(matched, goal.target, elapsedFrac),
    dataGapWarning: nullFrac > 0.10 ? `${_pctStr(nullFrac)} of posts have no date and are excluded` : null,
    contributingItems: items,
    trendSince: windowStart,
    lastDataAt: lastDataAt ? String(lastDataAt).slice(0, 10) : null,
  };
}

// ── placement_target ──────────────────────────────────────────────────────────
function _progressPlacement(db, goal, win, today) {
  const { windowStart, windowEnd, elapsedFrac } = win;
  const t = today || _todayISO();
  const platform = goal.platform || null;

  const params = [goal.accountId];
  let platformClause = '';
  if (platform) { platformClause = ' AND platform_key = ?'; params.push(platform); }
  // D5 (2026-09-25 optimize-16 w2pre): fold Daily Playlists re-capture twins
  // so one placement counts once toward the goal (read-only; twinIds kept).
  const accepted = uniquePitchRows(db.prepare(
    `SELECT id, playlist_name, curator_name, platform_key, track_title, status, date_pitched, date_resolved, release_id, payload_json, feedback
       FROM pitch_submissions
      WHERE account_id = ? AND status = 'accepted'${platformClause}`
  ).all(...params));

  let undated = 0;
  const inWindow = [];
  for (const r of accepted) {
    const when = parseLooseDate(r.date_resolved);
    if (!when) { undated++; continue; }
    if (when >= windowStart && when <= windowEnd) {
      inWindow.push({ kind: 'placement', id: r.id, playlistName: r.playlist_name || null, curatorName: r.curator_name || null, platformKey: r.platform_key, resolvedAt: when });
    }
  }
  const matched = inWindow.length;
  const lastDataAt = inWindow.reduce((mx, it) => (!mx || it.resolvedAt > mx ? it.resolvedAt : mx), null);

  let status;
  if (matched >= goal.target) status = 'achieved';
  else if (matched === 0 && t <= windowEnd) status = 'no_data';   // honest waiting, not red
  else if (t > windowEnd) status = 'behind';                      // deadline passed, short
  else status = paceStatus(matched, goal.target, elapsedFrac);

  return {
    matched,
    pct: _clamp01(matched / goal.target),
    status,
    dataGapWarning: undated > 0 ? `${undated} accepted placement${undated === 1 ? '' : 's'} have no resolved date and aren't on the timeline` : null,
    contributingItems: inWindow,
    trendSince: matched > 0 ? windowStart : null,
    lastDataAt: lastDataAt || null,
  };
}

// ── metric_target ──────────────────────────────────────────────────────────
function _progressMetric(db, goal, win, base, today) {
  const { windowStart, elapsedFrac } = win;
  const t = today || _todayISO();
  const latestRow = _latestMetricRow(db, goal.accountId, goal.platform, goal.metricKey);
  if (!latestRow) return noDataResult(base, 'No snapshot captured for this metric yet');
  const latest = { snapshotDate: latestRow.snapshot_date, value: Number(latestRow.value), ..._provFlags(latestRow) };
  const sourceFacts = _metricSourceFacts(db, latestRow);

  const current = latest.value;
  // FU-IMPORT import2: the progress figure is a rounded imported cell (≈), and/or a
  // reading imported from a file rather than captured; each only present when true.
  // A corrected cell on an imported day is the owner's typed figure, not a file
  // reading: it is neither ≈ (approxSeamSql already drops it) nor "imported".
  const approx = { ...(latest.approx ? { matchedApprox: true } : {}),
    ...(latest.imported && !latest.corrected ? { matchedImported: true } : {}) };
  const ageDays = _daysBetween(latest.snapshotDate, t);
  const baseline = goal.baselineValue;
  // travel from baseline → target; null when baseline missing or target<=baseline
  const travelPct = (baseline != null && goal.target > baseline)
    ? _clamp01((current - baseline) / (goal.target - baseline)) : null;

  if (ageDays > 14) {
    // STALENESS GATE — refuse pace/projection on stale data.
    return { ...base, matched: current, ...approx, pct: travelPct, status: 'no_data', trendSince: null,
      dataGapWarning: `Last data ${ageDays} days ago`, contributingItems: null, lastDataAt: latest.snapshotDate, sourceFacts };
  }

  const hist = _snapshotHistory(db, goal.accountId, goal.platform, goal.metricKey, windowStart);
  if (hist.length < 3) {
    return { ...base, matched: current, ...approx, pct: travelPct, status: 'no_data', trendSince: null,
      dataGapWarning: 'Not enough data', contributingItems: hist, lastDataAt: latest.snapshotDate, sourceFacts };
  }

  const status = current >= goal.target
    ? 'achieved'
    : (baseline != null ? paceStatus(current - baseline, goal.target - baseline, elapsedFrac) : 'on_track');
  return {
    matched: current,
    ...approx,
    pct: travelPct,
    status,
    dataGapWarning: baseline == null ? 'Baseline not captured at creation' : null,
    // `imported` points are file readings, not captures: goal-tracker paces from captures only.
    contributingItems: hist.map((p) => ({ ...p })),
    trendSince: windowStart,
    lastDataAt: latest.snapshotDate,
    sourceFacts,
  };
}

/**
 * computeGoalProgress(db, goal, opts?) → GoalProgressResult.
 * goal is the camelCase row. opts.today (ISO) is injectable for deterministic
 * window/pace tests; opts.personaKeys scopes cadence contributing items.
 */
function computeGoalProgress(db, goal, opts = {}) {
  const today = opts.today || _todayISO();
  const win = currentWindow(goal, today);
  const base = {
    goalId: goal.id, id: goal.id, type: goal.type, title: goal.title, target: goal.target,
    platform: goal.platform || '', marker: goal.marker || '', metricKey: goal.metricKey || '',
    windowUnit: goal.windowUnit, windowAnchor: goal.windowAnchor, baselineValue: goal.baselineValue ?? null,
    persistedStatus: goal.status, windowStart: win.windowStart, windowEnd: win.windowEnd,
    // elapsedFrac (0..1) is the fraction of the current window elapsed — the UI's
    // pace-marker position ("expected by now"). 1 for trailing cadence windows.
    elapsedFrac: win.elapsedFrac,
  };
  if (!db) return noDataResult(base, 'Database unavailable');

  let progress;
  if (goal.type === 'content_cadence') progress = _progressCadence(db, goal, win, opts.personaKeys || null);
  else if (goal.type === 'placement_target') progress = _progressPlacement(db, goal, win, today);
  else if (goal.type === 'metric_target') return { ...base, ..._progressMetric(db, goal, win, base, today) };
  else return noDataResult(base, 'Unknown goal type');

  return { ...base, ...progress };
}

function _rowToGoal(r) {
  return {
    id: r.id, accountId: r.account_id, type: r.type, title: r.title, target: r.target,
    windowUnit: r.window_unit, windowAnchor: r.window_anchor, marker: r.marker || '',
    platform: r.platform || '', metricKey: r.metric_key || '',
    baselineValue: r.baseline_value, baselineAt: r.baseline_at, status: r.status,
    createdAt: r.created_at, archivedAt: r.archived_at,
  };
}

// The (platform, metric) pairs that CAN back a metric_target goal — the new-goal
// form's capturability gate is populated from this so an uncaptured metric can't
// be targeted (prevents the permanent-0/X trap). Per metric, the latest level per
// platform that has any non-NULL value, with its staleness. v1 metrics only.
function _capturableMetrics(db, accountId, today) {
  const t = today || _todayISO();
  const out = {};
  for (const metric of ['followers', 'monthly_listeners']) {
    let rows;
    try {
      rows = db.prepare(
        `SELECT platform_key AS platformKey, snapshot_date AS snapshotDate, ${metric} AS level${_approxCol(db, metric)}
           FROM ${snapshotsFrom(db)}
          WHERE account_id = ? AND ${metric} IS NOT NULL
          ORDER BY platform_key ASC, snapshot_date DESC, scraped_at DESC`
      ).all(accountId);
    } catch (_) { rows = []; }
    const seen = new Set();
    const list = [];
    for (const r of rows) {
      if (seen.has(r.platformKey)) continue; // keep the freshest row per platform
      seen.add(r.platformKey);
      const ageDays = _daysBetween(r.snapshotDate, t);
      list.push({ platformKey: r.platformKey, level: Number(r.level), snapshotDate: r.snapshotDate, ageDays, stale: ageDays > 14,
        ...(r.approx_hit ? { approx: true } : {}) });
    }
    out[metric] = list.sort((a, b) => b.level - a.level);
  }
  return out;
}

/**
 * loadGoals(accountId, personaId?) → { goals: GoalProgressResult[], capturable, generatedAt }.
 * ARTIST-LEVEL; personaId only scopes cadence contributing items (never which goals exist).
 * `capturable` feeds the new-goal form's metric capturability gate.
 */
function loadGoals(accountId, personaId = null) {
  const db = tryDb();
  if (!db) return { ...EMPTY_GOALS };

  const account = db.prepare('SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL').get(accountId);
  if (!account) return { ...EMPTY_GOALS };

  let personaKeys = null;
  if (personaId) {
    try { personaKeys = resolvePersonaPlatformKeys(db, accountId, personaId) || null; } catch (_) { personaKeys = null; }
  }

  const rows = db.prepare(
    `SELECT * FROM goals WHERE account_id = ? AND status IN ('active','achieved')
      ORDER BY status ASC, created_at DESC`
  ).all(accountId);

  const goals = rows.map((r) => computeGoalProgress(db, _rowToGoal(r), { personaKeys }));
  return { goals, capturable: _capturableMetrics(db, accountId), generatedAt: new Date().toISOString() };
}

module.exports = {
  loadGoals,
  computeGoalProgress,
  latestMetricSnapshot,
  parseLooseDate,
  currentWindow,
  paceStatus,
  _capturableMetrics,
  METRIC_COLUMNS,
  EMPTY_GOALS,
};
