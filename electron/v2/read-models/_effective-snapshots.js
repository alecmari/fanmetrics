'use strict';

// _effective-snapshots.js — THE one read-model seam for the D18 corrections
// ledger (migration 063, 1.6 B5 "Correct a number").
//
// A 'value' correction is an OVERRIDE ROW for one cell (account, platform,
// metric, day); the stored reading in daily_snapshots is never rewritten.
// Every read model that prints a daily_snapshots number reads it through
// snapshotsFrom(db, alias) instead of naming the table, so an active
// correction applies identically everywhere the number prints, and an undo
// (reverted_at stamped) restores the stored reading everywhere at once.
//
//   snapshotsFrom(db)          → 'daily_snapshots daily_snapshots' or
//                                '(SELECT …) daily_snapshots'
//   snapshotsFrom(db, 's')     → same, aliased `s`
//
// Cost: when there is no active value correction (the common case, one
// partial-index probe), this returns the plain table and the query is
// byte-for-byte what it was. Only corrected databases pay for the join.
//
// Corrections are per platform account and never summed across platforms
// here: the override joins on the exact (account_id, platform_key, day).
// A correction whose platform_key is NULL does not apply to snapshots.

const CORRECTABLE = Object.freeze(['followers', 'following', 'total_posts', 'monthly_listeners', 'listeners']);
const ALIAS_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const _colsCache = new WeakMap();

function _columns(db) {
  let cols = _colsCache.get(db);
  if (!cols) {
    cols = db.prepare('PRAGMA table_info(daily_snapshots)').all().map((c) => c.name);
    if (cols.length) _colsCache.set(db, cols);
  }
  return cols;
}

function _hasActiveCorrections(db) {
  try {
    return Boolean(db.prepare(
      "SELECT 1 AS ok FROM corrections WHERE kind = 'value' AND reverted_at IS NULL AND platform_key IS NOT NULL LIMIT 1"
    ).get());
  } catch (_) {
    return false; // no corrections table (pre-063 or hand-built test schema)
  }
}

/** effectiveSnapshotsSql(db) → the corrected subquery body (for tests/audits). */
function effectiveSnapshotsSql(db) {
  const cols = _columns(db);
  const present = CORRECTABLE.filter((m) => cols.includes(m));
  // A corrected followers cell is an exact number a person typed: the stored
  // provenance ('rounded'/'og_likes') and display string ('13K') describe the
  // OLD reading, so they go with the correction (source -> 'manual', no
  // rounded display). Undo drops the override row and both come back. Only the
  // 'rounded' tag is rewritten: every other tag ('exact', 'unknown', 'og_likes',
  // untagged) states no rounding, and keeping it keeps the cell in the same
  // source family as its neighbours so a corrected end still differences.
  const fixed = {
    followers_source: "CASE WHEN c__.followers IS NOT NULL AND s__.followers_source = 'rounded' THEN 'manual' ELSE s__.followers_source END",
    followers_displayed: 'CASE WHEN c__.followers IS NOT NULL THEN NULL ELSE s__.followers_displayed END',
  };
  const select = cols.map((c) => {
    if (present.includes(c)) return `COALESCE(c__.${c}, s__.${c}) AS ${c}`;
    if (fixed[c] && present.includes('followers')) return `${fixed[c]} AS ${c}`;
    return `s__.${c} AS ${c}`;
  }).join(', ');
  const pivot = present.map((m) => `MAX(CASE WHEN metric = '${m}' THEN corrected_value END) AS ${m}`)
    .concat(["GROUP_CONCAT(DISTINCT metric) AS corrected_metrics"]).join(', ');
  return `SELECT ${select}, c__.corrected_metrics AS corrected_metrics
      FROM main.daily_snapshots s__
      LEFT JOIN (
        SELECT account_id, platform_key, subject_date, ${pivot}
          FROM main.corrections
         WHERE kind = 'value' AND reverted_at IS NULL AND platform_key IS NOT NULL
         GROUP BY account_id, platform_key, subject_date
      ) c__ ON c__.account_id = s__.account_id AND c__.platform_key = s__.platform_key
           AND c__.subject_date = s__.snapshot_date`;
}

/**
 * snapshotsFrom(db, alias = 'daily_snapshots') → a FROM-clause source.
 * Use as: `FROM ${snapshotsFrom(db, 's')} JOIN …` or `FROM ${snapshotsFrom(db)} WHERE …`.
 */
function snapshotsFrom(db, alias = 'daily_snapshots') {
  const a = ALIAS_RE.test(String(alias)) ? String(alias) : 'daily_snapshots';
  if (!db || !_hasActiveCorrections(db)) return `daily_snapshots ${a}`;
  return `(${effectiveSnapshotsSql(db)}) ${a}`;
}

/**
 * correctedCol(db, alias) → a SELECT expression naming which metrics of this
 * exact cell are overridden ('followers,monthly_listeners' or NULL). Pair it
 * with snapshotsFrom(db, alias) on the same alias; with no active correction
 * it is the literal NULL, so the query text stays valid either way.
 */
function correctedCol(db, alias = 'daily_snapshots') {
  const a = ALIAS_RE.test(String(alias)) ? String(alias) : 'daily_snapshots';
  if (!db || !_hasActiveCorrections(db)) return 'NULL';
  return `${a}.corrected_metrics`;
}

/** isCorrected(row, ...metrics) → true when the row's cell overrides any of those columns. */
function isCorrected(row, ...metrics) {
  const list = row && typeof row.corrected_metrics === 'string' ? row.corrected_metrics.split(',') : null;
  return !!list && metrics.some((m) => list.includes(m));
}

module.exports = { snapshotsFrom, effectiveSnapshotsSql, correctedCol, isCorrected, CORRECTABLE };
