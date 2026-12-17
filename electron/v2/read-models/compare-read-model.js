'use strict';

// COMPARE read-model — on-the-fly cross-post / hashtag-cohort comparison.
//
// Read-only, NO migration in v1: all matching (caption normalization, cross-post
// grouping, hashtag-cohort extraction) is computed in JS at read time over the
// latest metric point per post. The stored `engagement_rate` column is NULL for
// every row (10,505) and is NEVER read — engagement rate is recomputed in JS.
//
// The owner's #1 mandate (COMPARE-SPEC §0): never show inaccurate data, never
// fabricate a number, never silently drop or mis-bucket a post. `null` is never
// `0`. A platform that does not genuinely capture a metric yields `null`, which
// the renderer shows as "—". The ledger is a TRUE partition receipt proving no
// post was dropped.
//
// Export surface (COMPARE-RECONCILIATION A4): `loadCompare(db, accountId, opts)`
// is the ONLY DB-touching entry; every `_build*` helper takes the PRE-FETCHED
// rows that `_fetchCandidates` returns, so they unit-test with plain fixtures and
// no DB. The module never throws: `loadCompare` returns EMPTY_COMPARE when
// `tryDb()` is null / the account is missing, and `{ ok:false, error, code }` on
// an internal failure surfaced by the caller's try/catch.
//
// Persona scope is ON (post-ship I2, supersedes B10): `_fetchCandidates` resolves
// `opts.personaId` (|| null) to its enabled platform_keys via the shared
// `_persona-scope` helper and appends an `AND p.platform_key IN (…)` clause. null
// / absent / unknown persona === artist total (byte-for-byte today's behavior); a
// real persona scopes the candidate universe to its platform accounts; an empty
// persona (0 platforms) yields `AND 1 = 0` (an honest scoped empty, never the
// artist total). Because EVERY `_build*` pass reads the same pre-fetched rawRows,
// the ledger, hashtag menu and cohorts auto-scope and the partition invariant
// holds over the scoped universe with no extra step.

const { tryDb } = require('../db/helpers/db-safe');
const { resolvePersonaPlatformKeys, personaPlatformClause } = require('./_persona-scope');
// DEEP-032 / DEEP-059: single-source the metric-capability platform sets.
// STREAMING_CATALOG_BASE_PLATFORMS (catalog-row SQL exclusion) and
// PLATFORMS_NO_VIEWS (null-views gating) previously had local copies here that
// diverged from post-history/post-detail/goals; they now import from the shared
// module so adding a platform is a one-file change.
const {
  PLATFORMS_NO_VIEWS,
  STREAMING_CATALOG_BASE_PLATFORMS,
  measuredViews,
} = require('./_metric-capability');
const { COMPARE_METRIC_KEYS } = require('../../shared/compare-metrics');

// ── Constants (canonical, COMPARE-SPEC §2.2 / G27) ───────────────────────────

// Matching thresholds (E19 / SoundCloud guard / F23 / F26).
// 2026-09-25 optimize-16 w0-7: CORE_FLOOR_CHARS, MIN_AUTO_MATCH_CHARS and
// SC_BARE_MAX_CHARS moved (verbatim) to _same-post-match.js — the ONE definition
// of "the same post" shared with Content's creative suggestions. They are
// imported below and re-exported unchanged. See that module for the I1 notes.
const {
  CORE_FLOOR_CHARS,        // core (hashtags stripped) floor to auto-group / not-shortEmpty
  MIN_AUTO_MATCH_CHARS,    // legacy full-caption floor (kept for parity/exports)
  normalizeCaption: _normalizeCaption,
  captionCore: _captionCore,
  isSoundCloudBareTitle: _isSoundCloudBareTitle,
  groupConfidence: _groupConfidence,
  overrideKey: _overrideKey,
  stripZeroWidth: _stripZeroWidth,
} = require('./_same-post-match');
const THIN_COHORT_THRESHOLD = 8;   // <8 measurable posts → "thin data"
const HASHTAG_FLOOR         = 5;   // a tag needs ≥5 posts (scoped) to appear in the menu

// Metric axis — sourced from the shared module (COMPARE_METRIC_KEYS) so the list
// is proven in-sync with the renderer via tests/compare-customization.test.js.
const METRIC_KEYS = COMPARE_METRIC_KEYS;

// Frozen empty VM for the tryDb()-absent / missing-account path. Shaped so the
// adapter + view read it without a null-guard explosion. Mirrors EMPTY_GOALS.
const EMPTY_COMPARE = Object.freeze({
  ok: true,
  split: 'same-post',
  groups: Object.freeze([]),
  ledger: Object.freeze({
    totalSocial: 0, crossPostEvents: 0, postsInEvents: 0,
    highConf: 0, medConf: 0, reviewCount: 0,
    noCrossMatch: 0, shortEmptyCount: 0, catalogExcludedCount: 0, noMetricsCount: 0,
  }),
  cohortA: null,
  cohortB: null,
  overlapCount: 0,
  availableTags: Object.freeze([]),
  perPlatformCounts: Object.freeze({}),
  generatedAt: null,
});

// ── _fetchCandidates — the candidate SQL (the ONLY DB read) ──────────────────
//
// One parameterized query fetches every eligible social post with its LATEST
// metric point and its account handle. This row set is the universe over which
// all grouping, cohort, confidence, feasibility, and ledger work happens.
//
// Mirrors post-history-read-model.js:
//   - latest metric point via the MAX(captured_at) correlated sub-select (no
//     is_latest flag) — identical join shape.
//   - handle JOIN VERIFIED at post-history-read-model.js:342-353:
//     LEFT JOIN account_platforms ap ON ap.account_id = p.account_id AND
//     ap.platform_key = p.platform_key; select ap.username AS handle,
//     ap.label AS platform_label, ap.profile_url.
//   - streaming-catalog exclusion: p.base_platform NOT IN ('spotify','youtubemusic').
//   - deleted_at IS NULL.
//   - p.post_type IS in the SELECT (B7) — for reel labeling; gating is value-based.
//   - engagement_rate column is NEVER read (B11) — omitted from the SELECT.
//
// `has_metric_point` is 1 when a latest point exists, 0 otherwise (the LEFT JOIN
// yields NULL → COALESCE(...,0)). This is the load-bearing "do we have a real
// measurement?" flag; COALESCE(metric,0) on the raw columns is intentional for
// the math, with null-honesty applied in JS after fetch (_computeMetricValue).
function _fetchCandidates(db, accountId, opts = {}) {
  const catalog = [...STREAMING_CATALOG_BASE_PLATFORMS];
  const catalogPh = catalog.map(() => '?').join(',');

  // Platform chip filter (optional). [] = all eligible. A selected key matches on
  // the compound platform_key OR the base_platform (mirrors post-history's
  // multi-platform OR clause). Empty list emits NO clause — never `IN ()`.
  const platformList = Array.isArray(opts.platforms)
    ? opts.platforms.filter((x) => typeof x === 'string' && x) : [];
  const platPh = platformList.map(() => '?').join(',');
  const platClause = platformList.length
    ? ` AND (p.platform_key IN (${platPh}) OR p.base_platform IN (${platPh}))` : '';
  const platParams = platformList.length ? [...platformList, ...platformList] : [];

  // Date-range window (sinceDays). Valid values: 7|30|90|365|null (all-time).
  // SQLite datetime() arithmetic — same pattern as post-history-read-model.js.
  const VALID_SINCE_DAYS = new Set([7, 30, 90, 365]);
  const sinceDays = opts.sinceDays != null && VALID_SINCE_DAYS.has(Number(opts.sinceDays))
    ? Number(opts.sinceDays) : null;
  const sinceClause = sinceDays != null
    ? ` AND p.published_at >= datetime('now', '-${sinceDays} days')` : '';

  // I2 — Persona scope (supersedes B10). null/absent/unknown persona → empty
  // clause (artist total, byte-for-byte today). A real persona → AND p.platform_key
  // IN (its enabled keys); an empty persona (0 platforms) → AND 1 = 0 (honest
  // scoped empty). The clause ANDs with the optional platform-chip clause above, so
  // a chip outside the persona yields an honest empty for that platform (no reset).
  const personaKeys = resolvePersonaPlatformKeys(db, accountId, opts.personaId || null);
  const persona = personaPlatformClause(personaKeys, 'p');

  const sql = `
    SELECT p.id,
           p.platform_key,
           p.base_platform,
           p.post_type,
           p.caption,
           p.title,
           p.description,
           p.published_at,
           p.url,
           ap.username    AS handle,
           ap.label       AS platform_label,
           ap.profile_url AS profile_url,
           COALESCE(mp.likes,            0) AS likes,
           COALESCE(mp.comments,         0) AS comments,
           COALESCE(mp.views,            0) AS views,
           COALESCE(mp.shares,           0) AS shares,
           COALESCE(mp.saves,            0) AS saves,
           COALESCE(mp.has_metric_point, 0) AS has_metric_point
      FROM posts p
      LEFT JOIN account_platforms ap
             ON ap.account_id = p.account_id AND ap.platform_key = p.platform_key
      LEFT JOIN (
        SELECT pm.post_id, pm.likes, pm.comments, pm.views, pm.shares, pm.saves, 1 AS has_metric_point
          FROM post_metric_points pm
          JOIN (SELECT post_id, MAX(captured_at) AS c FROM post_metric_points
                WHERE account_id = ? GROUP BY post_id) lm
            ON lm.post_id = pm.post_id AND lm.c = pm.captured_at
      ) mp ON mp.post_id = p.id
     WHERE p.account_id = ?
       AND p.deleted_at IS NULL
       AND p.base_platform NOT IN (${catalogPh})
       ${platClause}${sinceClause}${persona.sql}
     ORDER BY (p.published_at IS NULL) ASC, p.published_at DESC
  `;
  // First accountId binds the account-scoped latest-per-post subquery (PERF/036).
  return db.prepare(sql).all(accountId, accountId, ...catalog, ...platParams, ...persona.params);
}

// ── Caption primitives ────────────────────────────────────────────────────────
//
// 2026-09-25 optimize-16 w0-7: _normalizeCaption, _captionCore,
// _isSoundCloudBareTitle, _groupConfidence and _overrideKey were extracted
// verbatim into ./_same-post-match.js (imported at the top of this file under
// these same names). Behaviour is byte-identical; the move lets Content's
// "same creative" suggestions reuse Compare's matcher instead of a second rule.

// ── _buildSamePostGroups — grouping + confidence precedence + same-base dedupe ─
//
// Operates on _fetchCandidates output. Emits { groups, ledger }. Groups are
// returned UNSORTED — the adapter sorts (A6).
//
// I1 (post-ship): groups key on the caption CORE (hashtags stripped via
// _captionCore), NOT the full normalized caption, so the same clip cross-posted
// with different per-platform hashtags (or a hashtag-less YouTube title) lands in
// ONE group. The CORE floor to auto-group is 8 chars (CORE_FLOOR_CHARS, lowered
// from the 12-char full-caption floor — real same-day cores like "jazzy zelda" are
// 11). A core < 8 → not grouped, counted as shortEmpty by the ledger. The display
// identity stays the longest FULL caption (with hashtags) so cards read naturally.
//
// Confidence precedence is the exact order in E18:
//   (1) time-window tier from UTC published_at (≤1d high / ≤3d medium / >3d review)
//   (2) short-caption override → force review (regardless of window)
//   (3) truncation demote one tier, floored at review (high→medium, medium→review)
// Review-reason prompt priority (E18): shortCaption > multiWeek(spanDays) > truncated.
function _buildSamePostGroups(rawRows) {
  const rows = Array.isArray(rawRows) ? rawRows : [];
  const byKey = new Map();
  for (const row of rows) {
    if (_isSoundCloudBareTitle(row)) continue;                  // → ledger.catalogExcludedCount
    const raw = row.caption || row.title || row.description || '';
    if (!raw.trim()) continue;                                  // empty → ledger.shortEmptyCount
    const { core, wasTruncated } = _captionCore(raw);           // I1: hashtag-stripped match key
    // I1: a core < 8 chars (incl. hashtag-only/empty) is UNMATCHABLE — it never
    // auto-groups and is counted as shortEmpty by the ledger (the same core+floor
    // test runs there). This supersedes the v1 "short caption still groups as
    // review" behavior: ignoring hashtags makes a too-short core too collision-prone
    // to merge two distinct posts, so we exclude rather than force-review.
    if (!core || core.length < CORE_FLOOR_CHARS) continue;
    const { normalized: fullNormalized } = _normalizeCaption(raw); // full caption (display identity)
    if (!byKey.has(core)) byKey.set(core, []);
    byKey.get(core).push({
      ...row,
      _core: core,
      _normalized: fullNormalized,
      _wasTruncated: wasTruncated,
    });
  }

  const groups = [];
  for (const [groupKey, groupRows] of byKey) {
    const bases = new Set(groupRows.map((r) => r.base_platform));
    if (bases.size < 2) continue;                               // single base → not a cross-post (E20)

    // E20 representative-row pick per base_platform:
    //   has_metric_point desc, then published_at desc, then platform_key asc.
    // The dropped extra is recorded in droppedExtras (the "+N more" marker) and
    // stays counted in the ledger (it is still a member of an event via the
    // representative? — NO: only the deduped rows land in the event; the dropped
    // extras are same-base duplicates, surfaced but NOT separately ledgered as
    // their own event. They remain in totalSocial and, being same-base-only
    // duplicates of an in-event post, are accounted as noCrossMatch by the ledger
    // pass since they are not in postsAccounted. See _buildLedger.)
    const deduped = [];
    const droppedExtras = {};
    const seen = new Set();
    const ranked = groupRows.slice().sort((a, b) =>
      (b.has_metric_point - a.has_metric_point)
      || (new Date(b.published_at || 0) - new Date(a.published_at || 0))
      || String(a.platform_key).localeCompare(String(b.platform_key)));
    for (const r of ranked) {
      if (seen.has(r.base_platform)) {
        droppedExtras[r.base_platform] = (droppedExtras[r.base_platform] || 0) + 1;
        continue;
      }
      seen.add(r.base_platform);
      deduped.push(r);
    }

    const conf = _groupConfidence(deduped);
    // I1: short-core rows are excluded from grouping entirely (the 8-char floor in
    // the loop above), so no in-group row is ever short → isShortCaption is now
    // structurally false. The field + shortCaption reviewReason are retained for VM
    // shape stability; the short-override step (2) of the E18 precedence is a no-op.
    const isShortCaption = false;
    let tier = conf.tier;                                       // (2) short override no-op (I1)
    const wasTruncated = deduped.some((r) => r._wasTruncated);
    if (wasTruncated && tier === 'high') tier = 'medium';       // (3) truncation demote
    else if (wasTruncated && tier === 'medium') tier = 'review';

    // I1: display caption = the LONGEST full caption (hashtags + original casing
    // preserved) across the group's deduped arms, so a hashtag-less YouTube title
    // never wins over a fully-tagged Instagram caption and cards read naturally.
    // The match key (groupKey) is the hashtag-stripped core; this is display only.
    const displayCaption = deduped.reduce((best, r) => {
      const full = r.caption || r.title || r.description || '';
      return full.length > best.length ? full : best;
    }, '');

    groups.push({
      groupKey,                                                 // I1: caption CORE (hashtag-stripped match key)
      displayCaption,                                           // I1: longest full caption (with hashtags)
      overrideKey: _overrideKey(deduped.map((r) => r.id)),      // A5: sorted post-id list, NO hash
      rows: deduped,
      droppedExtras,                                            // { base_platform: n } → "+N more"
      confidence: tier,
      spanDays: conf.spanDays,
      wasTruncated,
      isShortCaption,                                           // I1: always false (short cores excluded)
      // Review-reason priority (E18) minus the now-unreachable shortCaption:
      // multiWeek(spanDays > 3) > truncated.
      reviewReason: (conf.spanDays != null && conf.spanDays > 3) ? 'multiWeek'
        : wasTruncated ? 'truncated' : null,
    });
  }

  return { groups, ledger: _buildLedger(rows, groups) };
}

// ── _buildLedger — the TRUE partition (D15, D16) ─────────────────────────────
//
// ONE ledger object. The adapter→view maps it field-for-field. Partition law:
//   postsInEvents + noCrossMatch + shortEmptyCount + catalogExcludedCount === totalSocial
// A runtime assertion logs a visible warning if it fails (never silently wrong).
//   - crossPostEvents = highConf + medConf + reviewCount (events, not posts);
//     medConf is SURFACED (the "matched · N days apart" tier), not folded into review.
//   - noMetricsCount is an ORTHOGONAL annotation ("of which N have no metrics
//     yet"), NOT a partition term — a no-metrics post can also be in an event.
//   - shortEmptyCount = null/empty/<8-char CORE ONLY (I1: the core is the
//     hashtag-stripped match key, so a hashtag-only caption also lands here).
//   - catalogExcludedCount = SoundCloud bare-title — a separate counter.
function _buildLedger(rawRows, groups) {
  const rows = Array.isArray(rawRows) ? rawRows : [];
  const grps = Array.isArray(groups) ? groups : [];
  const ledger = {
    totalSocial: 0, crossPostEvents: 0, postsInEvents: 0,
    highConf: 0, medConf: 0, reviewCount: 0,
    noCrossMatch: 0, shortEmptyCount: 0, catalogExcludedCount: 0, noMetricsCount: 0,
  };

  // Per-event tier counts; crossPostEvents = highConf + medConf + reviewCount.
  const postsAccounted = new Set();
  for (const g of grps) {
    ledger.crossPostEvents++;
    if (g.confidence === 'high') ledger.highConf++;
    else if (g.confidence === 'medium') ledger.medConf++;       // surfaced, not folded (D16)
    else ledger.reviewCount++;
    for (const r of g.rows) {
      ledger.postsInEvents++;
      postsAccounted.add(r.id);
    }
  }

  for (const row of rows) {
    ledger.totalSocial++;
    if (!row.has_metric_point) ledger.noMetricsCount++;         // orthogonal annotation (D16)
    if (postsAccounted.has(row.id)) continue;                   // already in an event
    if (_isSoundCloudBareTitle(row)) { ledger.catalogExcludedCount++; continue; }
    const raw = row.caption || row.title || row.description || '';
    const { core } = _captionCore(raw);                          // I1: same hashtag-stripped key as grouping
    if (!core || core.length < CORE_FLOOR_CHARS) ledger.shortEmptyCount++;  // null/empty/hashtag-only/<8 core ONLY
    else ledger.noCrossMatch++;                                 // single-platform / same-base-only caption
  }

  // D16 TRUE PARTITION invariant — runtime assertion (visible warning on failure).
  const partition = ledger.postsInEvents + ledger.noCrossMatch
    + ledger.shortEmptyCount + ledger.catalogExcludedCount;
  if (partition !== ledger.totalSocial) {
    try {
      require('electron-log').warn(
        `[compare] ledger partition mismatch: ${partition} != ${ledger.totalSocial}`,
      );
    } catch (_) { /* electron-log unavailable in pure-unit context — non-fatal */ }
  }
  return ledger;
}

// ── _computeMetricValue — metric math with null-honesty (B7, B8) ─────────────
//
// Views are "measured" iff the latest-point views > 0 (B7). This single value
// rule subsumes PLATFORMS_NO_VIEWS (always-0), Instagram non-reels (0), and the
// capital-'Reel' quirk (views NULL). NEVER show a 0/null views cell as real;
// NEVER compute ER off a 0/null base. No metric point → null for EVERY metric.
function _computeMetricValue(row, metricKey) {
  if (!row) return null;
  const hasPt = !!row.has_metric_point;
  if (!hasPt) return null;                                      // no point → null for all metrics

  // HARD-017 / HARD-019: this file's shape+value gate WAS the reference
  // implementation — it is now the shared one. `measuredViews` carries the exact
  // same rule (IG reel/video/permalink allow-list, the same test extended to
  // Facebook's video/reel shapes, and B7's "measured iff > 0"), so every read
  // model answers identically for the same row instead of this one being right
  // alone. See electron/v2/read-models/_metric-capability.js.
  const views = measuredViews(row);
  const likes = row.likes;
  const comments = row.comments;

  switch (metricKey) {
    case 'views':    return views;
    case 'likes':    return likes;
    case 'comments': return comments;
    case 'total_engagement':
      // likes/comments are real numbers when has_metric_point; only null when
      // BOTH are somehow absent. (?? operands parenthesized — B8.)
      return (likes == null && comments == null) ? null : (likes ?? 0) + (comments ?? 0);
    case 'engagement_rate': {                                   // B8: parenthesize ALL ?? operands
      if (views == null || views <= 0) return null;            // divide-by-zero → null (never NaN)
      const l = (likes ?? 0), c = (comments ?? 0);
      return (l + c) / views;                                  // raw ratio; the view formats X.XX%
    }
    default: return null;
  }
}

// ── _classifyFeasibility — graceful per-group metric downgrade (D, §3.5) ──────
//
// rows: the post rows of ONE group.
//   no_metrics  — no row has a metric point (the 392 case).
//   er          — ≥2 arms have views → ER + honest bars.
//   er_partial  — exactly 1 arm has views; others '—', no bar comparison.
//   total_only  — 0 view arms → total engagement, raw banner (e.g. all-Bluesky,
//                 or a group whose posts simply have no measured views).
function _classifyFeasibility(rows) {
  const arms = Array.isArray(rows) ? rows : [];
  let withViews = 0;
  let anyMetrics = false;
  for (const r of arms) {
    if (r && r.has_metric_point) anyMetrics = true;
    const v = _computeMetricValue(r, 'views');
    if (v != null && v > 0) withViews++;
  }
  if (!anyMetrics)     return 'no_metrics';
  if (withViews >= 2)  return 'er';
  if (withViews === 1) return 'er_partial';
  return 'total_only';
}

// ── _buildHashtagCohorts — overlap/exclusive (F24), median (F26) ─────────────
//
// Two cohorts (A, B) of one extracted post-tag table. Takes pre-fetched rows; no
// DB. Extraction regex /#[\p{L}\p{N}_]+/gu runs over the NFC + strip-invisibles
// caption; tags are lowercased and de-duped per post (a post tagged #fyp twice
// counts once for #fyp). Truncated captions suppress their final chopped tag
// (the "#fy from #fyp" phantom). The menu floor is ≥5 posts (F23) on the SCOPED
// count — _fetchCandidates already applied the platform filter, so the rows here
// are the scoped universe and the per-platform table lets the renderer rescope
// without a re-query.
//
// Returns { cohortA, cohortB, overlapCount, overlapPctA, overlapPctB, disjoint,
//   availableTags, perPlatformCounts }. Each cohort (or null when its tag is
// unset) is { tag, postCount, withMetrics, thin, disjoint, perPlatform:
// { [base]: { median, count, nonNullCount, thin, noData } } }.
function _extractTags(row) {
  const raw = row.caption || row.title || row.description || '';
  if (!raw || !raw.includes('#')) return [];
  // Normalize for extraction: NFC + strip invisibles (BEFORE matching) so a
  // zero-width char inside a tag doesn't split it. Lowercase the matched tags.
  let s = _stripZeroWidth(raw.normalize('NFC'));
  // Truncation phantom suppression: if the caption ends with '…', its final token
  // is chopped, so drop a trailing partial tag before extracting.
  const truncated = /…\s*$/.test(s);
  if (truncated) s = s.replace(/\s*\S*…\s*$/, '');
  const matches = s.match(/#[\p{L}\p{N}_]+/gu) || [];
  const out = new Set();
  for (const m of matches) out.add(m.toLowerCase());           // de-dupe per post, leading '#' kept
  return [...out];
}

// Median of an array of finite numbers (already filtered of nulls). Empty → null.
function _median(values) {
  const vals = values.filter((v) => v != null && Number.isFinite(v)).slice().sort((a, b) => a - b);
  if (!vals.length) return null;
  const mid = Math.floor(vals.length / 2);
  return vals.length % 2 === 0 ? (vals[mid - 1] + vals[mid]) / 2 : vals[mid];
}

// Build one cohort's per-platform medians for a given metric over the post rows
// that carry `tag`. The rate metric uses the median per-post RATE (never pooled
// total-likes/total-views — F26/§3.3). Nulls are EXCLUDED from the median, never
// treated as 0; nonNullCount is reported alongside.
function _cohortFor(tag, rows, metricKey, overlapIds) {
  if (!tag) return null;
  const ov = overlapIds instanceof Set ? overlapIds : new Set();
  const members = rows.filter((r) => _extractTags(r).includes(tag));
  const byBase = new Map();
  let withMetrics = 0;
  for (const r of members) {
    if (r.has_metric_point) withMetrics++;
    const base = r.base_platform;
    if (!byBase.has(base)) byBase.set(base, []);
    byBase.get(base).push(r);
  }
  const perPlatform = {};
  let measurableTotal = 0;
  for (const [base, baseRows] of byBase) {
    // Per-post {value, inOverlap, allMetrics} so the adapter can re-derive the
    // exclusive (A-not-B) median CLIENT-SIDE (F24) and also switch metrics
    // without an IPC round trip (adapter-only rescope, Work Item 3).
    const posts = baseRows.map((r) => ({
      value: _computeMetricValue(r, metricKey),
      inOverlap: ov.has(r.id),
      allMetrics: {
        engagement_rate: _computeMetricValue(r, 'engagement_rate'),
        views:           _computeMetricValue(r, 'views'),
        likes:           _computeMetricValue(r, 'likes'),
        comments:        _computeMetricValue(r, 'comments'),
        total_engagement: _computeMetricValue(r, 'total_engagement'),
      },
    }));
    const values = posts.map((p) => p.value);
    const nonNull = values.filter((v) => v != null && Number.isFinite(v));
    measurableTotal += nonNull.length;
    perPlatform[base] = {
      median: _median(values),
      count: baseRows.length,
      nonNullCount: nonNull.length,
      thin: nonNull.length > 0 && nonNull.length < THIN_COHORT_THRESHOLD,
      noData: nonNull.length === 0,
      posts,
    };
  }
  return {
    tag,
    postCount: members.length,
    withMetrics,
    thin: measurableTotal < THIN_COHORT_THRESHOLD,             // <8 measurable posts overall (F26)
    disjoint: false,                                           // set by the caller after A∩B platform check
    perPlatform,
  };
}

function _buildHashtagCohorts(rawRows, opts = {}) {
  const rows = Array.isArray(rawRows) ? rawRows : [];
  const metricKey = METRIC_KEYS.includes(opts.metric) ? opts.metric : 'engagement_rate';
  const tagA = (typeof opts.hashtagA === 'string' && opts.hashtagA) ? opts.hashtagA.toLowerCase() : null;
  const tagB = (typeof opts.hashtagB === 'string' && opts.hashtagB) ? opts.hashtagB.toLowerCase() : null;

  // ── Menu: distinct tags + per-platform counts (the rescope table ships once) ──
  // perPlatformCounts[tag][base] = number of posts on that base carrying the tag.
  // availableTags = [{ tag, count }] with count = total posts carrying the tag,
  // floor ≥5 (the renderer re-applies the floor on the scoped count when the
  // platform filter changes — F23).
  const perPlatformCounts = {};
  const totalCounts = new Map();
  for (const row of rows) {
    const base = row.base_platform;
    for (const tag of _extractTags(row)) {
      totalCounts.set(tag, (totalCounts.get(tag) || 0) + 1);
      if (!perPlatformCounts[tag]) perPlatformCounts[tag] = {};
      perPlatformCounts[tag][base] = (perPlatformCounts[tag][base] || 0) + 1;
    }
  }
  const availableTags = [...totalCounts.entries()]
    .filter(([, count]) => count >= HASHTAG_FLOOR)             // floor ≥5 (F23)
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => (b.count - a.count) || a.tag.localeCompare(b.tag));

  // ── Overlap (F24) — computed BEFORE the cohorts so each cohort can ship the
  // per-post inOverlap flags the adapter needs for exact exclusive (A-not-B). ──
  const idsA = new Set();
  const idsB = new Set();
  if (tagA || tagB) {
    for (const row of rows) {
      const tags = _extractTags(row);
      if (tagA && tags.includes(tagA)) idsA.add(row.id);
      if (tagB && tags.includes(tagB)) idsB.add(row.id);
    }
  }
  const overlapIds = new Set();
  if (tagA && tagB) for (const id of idsA) if (idsB.has(id)) overlapIds.add(id);

  // ── Cohorts (carry per-post inOverlap via overlapIds) ──
  let cohortA = _cohortFor(tagA, rows, metricKey, overlapIds);
  let cohortB = _cohortFor(tagB, rows, metricKey, overlapIds);

  const overlapCount = overlapIds.size;
  const overlapPctA = (tagA && tagB && idsA.size > 0) ? overlapCount / idsA.size : null;
  const overlapPctB = (tagA && tagB && idsB.size > 0) ? overlapCount / idsB.size : null;

  // Disjoint coverage (F25): A and B share NO platform in scope. The renderer
  // shows "these cohorts share no platform" rather than rows of "—".
  let disjoint = false;
  if (cohortA && cohortB) {
    const basesA = new Set(Object.keys(cohortA.perPlatform));
    const basesB = new Set(Object.keys(cohortB.perPlatform));
    disjoint = basesA.size > 0 && basesB.size > 0
      && ![...basesA].some((b) => basesB.has(b));
    cohortA = { ...cohortA, disjoint };
    cohortB = { ...cohortB, disjoint };
  }

  return {
    cohortA,
    cohortB,
    overlapCount,
    overlapPctA,
    overlapPctB,
    disjoint,
    availableTags,
    perPlatformCounts,
  };
}

// ── loadCompare — orchestration (the ONLY DB-touching entry) ─────────────────
//
// Returns the CompareVM CORE (groups UNSORTED — the adapter sorts, A6; raw
// cohorts — the adapter pools / exclusive-partitions). Never throws. The IPC
// handler wraps this and surfaces { ok:false, error, code } on a thrown error;
// here we only return EMPTY_COMPARE for the no-db / missing-account paths.
function loadCompare(db, accountId, opts = {}) {
  if (!db) return EMPTY_COMPARE;
  const acct = db
    .prepare('SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL')
    .get(accountId);
  if (!acct) return EMPTY_COMPARE;

  const rows = _fetchCandidates(db, accountId, opts);

  if (opts.split === 'hashtag') {
    const ht = _buildHashtagCohorts(rows, opts);
    return {
      ok: true,
      split: 'hashtag',
      ...ht,
      // The ledger is still a true partition for the same universe (no events in
      // the hashtag split — events belong to the same-post engine).
      ledger: _buildLedger(rows, []),
      generatedAt: new Date().toISOString(),
    };
  }

  const { groups, ledger } = _buildSamePostGroups(rows);
  // Enrich each group's rows with the five computed metrics so the renderer-side
  // adapter (which cannot import this electron-side module across the boundary)
  // gets the null-honest values without recomputing. _computeMetricValue stays
  // the single source of truth for the null rules (B7/B8). The raw row fields the
  // adapter needs (id, platform_key, base_platform, handle, platform_label,
  // published_at, caption/title/description) are already present via the spread.
  const shaped = groups.map((g) => ({
    ...g,
    feasibility: _classifyFeasibility(g.rows),
    rows: g.rows.map((r) => ({ ...r, metrics: _computeRowMetrics(r) })),
  }));
  return {
    ok: true,
    split: 'same-post',
    groups: shaped,
    ledger,
    generatedAt: new Date().toISOString(),
  };
}

// All five metric values for one row, each number | null, via the single
// null-honest accessor. Surfaced on each group row by loadCompare so the
// renderer adapter reshapes without re-implementing the null rules.
function _computeRowMetrics(row) {
  return {
    engagement_rate: _computeMetricValue(row, 'engagement_rate'),
    views: _computeMetricValue(row, 'views'),
    likes: _computeMetricValue(row, 'likes'),
    comments: _computeMetricValue(row, 'comments'),
    total_engagement: _computeMetricValue(row, 'total_engagement'),
  };
}

module.exports = {
  loadCompare,            // the ONLY DB-touching entry
  _fetchCandidates,       // internal candidate SQL (exported for the harden/recount tests)
  _normalizeCaption,      // pure
  _captionCore,           // I1: pure hashtag-stripped match key → { core, wasTruncated }
  _buildSamePostGroups,   // pre-fetched rows → { groups, ledger }
  _buildHashtagCohorts,   // pre-fetched rows → cohorts/menu
  _buildLedger,           // pre-fetched rows → LedgerVM (true partition)
  _computeMetricValue,    // pure metric accessor with null-honesty
  _classifyFeasibility,   // pure: 'er' | 'er_partial' | 'total_only' | 'no_metrics'
  _isSoundCloudBareTitle, // pure guard
  EMPTY_COMPARE,          // frozen empty VM for the tryDb()-absent path
  // Named constants surfaced for the test plan / handlers parity.
  PLATFORMS_NO_VIEWS,
  STREAMING_CATALOG_BASE_PLATFORMS,
  METRIC_KEYS,
  MIN_AUTO_MATCH_CHARS,    // legacy full-caption floor (parity)
  CORE_FLOOR_CHARS,        // I1: live core auto-group / shortEmpty floor (8)
  HASHTAG_FLOOR,
  THIN_COHORT_THRESHOLD,
};
