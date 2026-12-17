'use strict';

// Sources read model (3.5 rewrite, Phase D).
//
// Returns the stream-source mix per platform from `audience_sources`
// (migration 008). ARTIST-LEVEL: keys on account_id, never persona-scoped.
//
// House conventions (mirrored from discography-read-model):
//  - `tryDb()` swallows a missing/un-bootstrapped DB and returns null.
//  - Every early-exit returns a FRESH spread of a frozen EMPTY (never the
//    frozen object itself) so a caller cannot mutate shared state.
//  - Synchronous, parameterized SQL only. No async, no string-built SQL.
//
// Source table (migration 008): audience_sources
// Write-model: electron/v2/write-models/audience.js (upsertAudienceSource)

const { tryDb } = require('../db/helpers/db-safe');

const EMPTY_SOURCES = Object.freeze({
  platforms: Object.freeze([]),
});


/**
 * loadSources(accountId, opts?) → { platforms: [{ platformKey, segments: [{ source, pct }] }] }
 *
 * Returns the latest captured_at stream-source mix per platform for the given
 * account. "Latest" is the MAX(captured_at) per platform_key. Each platform
 * entry carries an ordered list of {source, pct} segments.
 *
 * opts is accepted for API symmetry (e.g. future scope:'release' with releaseId)
 * but is currently unused — sources are always artist-level.
 *
 * Returns a frozen EMPTY spread when the DB is unavailable or the account has
 * no rows in audience_sources.
 */
// CC-7: default e.g. 26 windows, hard-capped to keep the payload bounded.
const DEFAULT_WINDOW_LIMIT = 26;
function wantsWindows(opts) {
  return !!(opts && opts.includeWindows === true);
}
function resolveWindowLimit(opts) {
  const raw = opts && Number.isFinite(opts.windowLimit) ? Math.floor(opts.windowLimit) : DEFAULT_WINDOW_LIMIT;
  return Math.max(1, Math.min(raw, 200));
}

function loadSources(accountId, opts) {
  if (!accountId) return { ...EMPTY_SOURCES };
  const db = tryDb();
  if (!db) return { ...EMPTY_SOURCES };

  // For each platform, find the latest captured_at, then fetch its rows.
  const latestRows = db.prepare(`
    SELECT platform_key, MAX(captured_at) AS latest_at
    FROM audience_sources
    WHERE account_id = ?
    GROUP BY platform_key
  `).all(accountId);

  if (!latestRows.length) return { ...EMPTY_SOURCES };

  // PERF-154-6 (finding 6): ONE batched query for every platform's latest
  // window instead of one stmt.all() per platform in a loop — mirrors the
  // house pattern already used a few lines below for the opt-in `windows[]`
  // series (see the `PERF (CC-7 N+1)` comments). Each (platform_key,
  // latest_at) pair is matched exactly via an OR-of-ANDs predicate (SQLite has
  // no tuple-IN syntax), so this reproduces "the rows for exactly this
  // platform's own latest captured_at" — never a different platform's window.
  // The single ORDER BY (percentage DESC, source ASC) is the SAME sort every
  // per-platform query used, so grouping the flat result by platform_key below
  // preserves each platform's original within-window row order exactly.
  const pairs = latestRows.map((r) => [r.platform_key, r.latest_at]);
  const pairClause = pairs.map(() => '(platform_key = ? AND captured_at = ?)').join(' OR ');
  const pairParams = pairs.flat();
  // WU-B6: fetch source_origin (migration 009) so the renderer can badge
  // the data origin per platform. NULL = legacy extension row → 'extension'.
  const allRows = db.prepare(`
    SELECT platform_key, source, percentage, source_origin
    FROM audience_sources
    WHERE account_id = ? AND (${pairClause})
    ORDER BY percentage DESC, source ASC
  `).all(accountId, ...pairParams);

  const byPlatform = new Map();
  for (const row of allRows) {
    const arr = byPlatform.get(row.platform_key);
    if (arr) arr.push(row); else byPlatform.set(row.platform_key, [row]);
  }

  const platforms = [];
  for (const { platform_key } of latestRows) {
    const rows = byPlatform.get(platform_key) || [];
    // source_origin is per-row but semantically describes the whole capture
    // window (all rows for a given platform + captured_at come from the same
    // collection run). Use the first row's source_origin as the window origin;
    // NULL → 'extension' (the legacy sentinel per §1.3 / migration 009).
    const windowSourceOrigin = (rows.length && rows[0].source_origin != null)
      ? rows[0].source_origin
      : 'extension';
    const segments = rows.map((r) => ({ source: r.source, pct: r.percentage }));
    platforms.push({ platformKey: platform_key, sourceOrigin: windowSourceOrigin, segments });
  }

  // CC-7 (opt-in): attach the over-time `windows[]` series per platform. Each
  // window carries its own capturedAt (the latest path intentionally does not
  // expose one). Reuses the existing per-window stmt → no flattening. DATA LAYER
  // ONLY; the renderer is untouched. See docs/handoffs/CC-7-OVER-TIME-SPEC.md.
  if (wantsWindows(opts) && platforms.length) {
    const limit = resolveWindowLimit(opts);
    const winStmt = db.prepare(`
      SELECT DISTINCT captured_at
      FROM audience_sources
      WHERE account_id = ? AND platform_key = ?
      ORDER BY captured_at DESC
      LIMIT ?
    `);
    for (const platform of platforms) {
      // PERF (CC-7 N+1): ONE batched IN(...) query per platform instead of one
      // stmt.all per captured_at window, regrouped in JS. Per-window row order
      // (percentage DESC, source ASC) is preserved by the shared ORDER BY, so
      // the emitted VM is byte-identical to the per-window version.
      const capturedAts = winStmt.all(accountId, platform.platformKey, limit)
        .map(({ captured_at }) => captured_at);
      const byWindow = new Map(capturedAts.map((c) => [c, []]));
      if (capturedAts.length) {
        const batched = db.prepare(`
          SELECT captured_at, source, percentage, source_origin
          FROM audience_sources
          WHERE account_id = ? AND platform_key = ?
            AND captured_at IN (${capturedAts.map(() => '?').join(',')})
          ORDER BY percentage DESC, source ASC
        `).all(accountId, platform.platformKey, ...capturedAts);
        for (const row of batched) {
          const group = byWindow.get(row.captured_at);
          if (group) group.push(row);
        }
      }
      platform.windows = capturedAts.map((capturedAt) => {
        const wr = byWindow.get(capturedAt) || [];
        const sourceOrigin = (wr.length && wr[0].source_origin != null) ? wr[0].source_origin : 'extension';
        return {
          capturedAt,
          sourceOrigin,
          segments: wr.map((r) => ({ source: r.source, pct: r.percentage })),
        };
      });
    }
  }

  return { platforms };
}

module.exports = { loadSources };
