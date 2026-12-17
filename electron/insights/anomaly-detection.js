/**
 * Anomaly Detection (statistical — no LLM)
 *
 * Extracted verbatim from the retired `electron/ai/stats.js` when the LLM
 * subsystem was removed (owner ruling 2026-08-31: "by AI, I mean LLM").
 * NOTHING here involves a language model — it is pure z-score / percent-change
 * arithmetic over the owner's own scraped snapshots, plus a follower-provenance
 * regression check. It survived the removal precisely because it is honest
 * statistics the dashboard already depends on.
 *
 * Exports:
 * - detectAnomalies(latestData, historyByPlatform, threshold) — z-score > 2.0
 *   flagging, a flat-baseline percent-jump fallback, and provenance-regression
 *   detection, each carrying renderer-facing { kind, title, body } strings.
 * - loadAccountData(accountId) — the snapshot/history loader the handler needs.
 */

const { getBasePlatform } = require('../v2/db/helpers/platform');

// Lazy require to avoid circular deps with ../store which transitively pulls
// electron APIs.
let _store = null;
function store() {
  if (!_store) _store = require('../store');
  return _store;
}

// --- Basic Statistics ---

function mean(arr) {
  if (!arr || arr.length === 0) return 0;
  return arr.reduce((sum, v) => sum + v, 0) / arr.length;
}

function stddev(arr) {
  if (!arr || arr.length < 2) return 0;
  const m = mean(arr);
  const variance = arr.reduce((sum, v) => sum + (v - m) ** 2, 0) / arr.length;
  return Math.sqrt(variance);
}

function zScore(value, m, sd) {
  if (sd === 0) return 0;
  return (value - m) / sd;
}

function percentChange(oldVal, newVal) {
  if (oldVal === 0) return newVal === 0 ? 0 : 100;
  return +((newVal - oldVal) / oldVal * 100).toFixed(2);
}

function safeNumber(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

// --- Anomaly Detection ---

// Quality ranks for follower-count provenance. Mirrors SOURCE_RANK in
// electron/store/shared/analytics-entry.js — kept here so the stats engine can
// flag a current `rounded` follower number that contradicts a prior
// exact/graph/manual snapshot (a provenance regression the user should see,
// not present as fact). Keep in sync with analytics-entry.js.
const _SOURCE_RANK = { graph: 4, exact: 4, manual: 3, og_likes: 2, rounded: 1, unknown: 0 };
function _rankSource(s) {
  return Object.prototype.hasOwnProperty.call(_SOURCE_RANK, s) ? _SOURCE_RANK[s] : 0;
}

// Human-readable metric labels for anomaly cards (the renderer shows these
// verbatim in the insight title/body).
const _METRIC_LABELS = {
  followers: 'Followers',
  avg_likes_recent: 'Average likes',
  avg_comments_recent: 'Average comments',
  avg_views_recent: 'Average views',
  engagement_rate: 'Engagement rate',
};
function _metricLabel(metric) {
  return _METRIC_LABELS[metric] || String(metric || 'Metric');
}

function _platformLabel(platform) {
  const base = getBasePlatform(platform || '');
  if (!base) return 'This platform';
  return base.charAt(0).toUpperCase() + base.slice(1);
}

// Build the renderer-facing { kind, title, body } fields for an anomaly. The
// dashboard insight card reads exactly these three strings (plus `platform`);
// without them every anomaly rendered as the generic "Insight / signal"
// placeholder and the real number never reached the user.
function _describeAnomaly(a) {
  const metricName = _metricLabel(a.metric);
  const plat = _platformLabel(a.platform);
  const isDrop = a.direction === 'drop';
  const kind = isDrop ? 'Drop' : 'Spike';
  const pct = typeof a.changePercent === 'number'
    ? `${a.changePercent >= 0 ? '+' : ''}${a.changePercent}%`
    : null;
  const title = `${plat} ${metricName.toLowerCase()} ${isDrop ? 'dropped' : 'spiked'}`;
  const valueStr = Number.isFinite(a.currentValue) ? a.currentValue.toLocaleString('en-US') : String(a.currentValue);
  const baselineStr = Number.isFinite(a.mean) ? a.mean.toLocaleString('en-US') : String(a.mean);
  const body =
    `${metricName} is now ${valueStr}` +
    (pct ? ` (${pct} vs a typical ${baselineStr})` : ` vs a typical ${baselineStr}`) +
    `. ${isDrop ? 'An unexpected decline — verify before treating it as fact.' : 'A sharp rise worth a look.'}`;
  return { kind, title, body };
}

// Merge the renderer-facing { kind, title, body } onto an analytic anomaly
// object WITHOUT dropping any of its existing analytic fields (platform,
// metric, currentValue, mean, stddev, zScore, score, direction, changePercent,
// detectionMethod). The dashboard insight card reads kind/title/body; the math
// fields are kept for downstream consumers and sorting.
function _withDescription(anomaly) {
  return { ...anomaly, ..._describeAnomaly(anomaly) };
}

// Find the most recent prior history entry that carried a KNOWN follower
// source (a source present in _SOURCE_RANK other than 'unknown'/absent). The
// history array is appended chronologically (oldest first, newest last; see
// analytics-store.saveAnalyticsData), so we scan from the end backward.
function _mostRecentKnownSourceEntry(history) {
  if (!Array.isArray(history)) return null;
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i];
    const src = entry && typeof entry.followers_source === 'string' ? entry.followers_source : null;
    if (src && Object.prototype.hasOwnProperty.call(_SOURCE_RANK, src) && _SOURCE_RANK[src] > 0) {
      return entry;
    }
  }
  return null;
}

// Gap B: follower-provenance regression detector. Flags the case where the
// latest snapshot's `followers_source` ranks STRICTLY LOWER than the most
// recent prior snapshot that had a known source (e.g. now 'rounded', was
// 'exact'/'graph'/'manual') AND the follower value actually changed/decreased.
// This surfaces "we lost the exact follower number for X" so a rounded value is
// never silently presented as fact. Returns a fully-described anomaly object or
// null. If `followers_source` is absent from the input rows this returns null
// (no fabrication) — but the field IS present on real persisted entries, so it
// activates organically.
function _detectProvenanceRegression(platform, current, history) {
  const currentSource = current && typeof current.followers_source === 'string'
    ? current.followers_source
    : null;
  if (!currentSource || !Object.prototype.hasOwnProperty.call(_SOURCE_RANK, currentSource)) {
    return null;
  }

  const priorEntry = _mostRecentKnownSourceEntry(history);
  if (!priorEntry) return null;
  const priorSource = priorEntry.followers_source;

  const currentRank = _rankSource(currentSource);
  const priorRank = _rankSource(priorSource);
  // Only a STRICTLY LOWER current rank is a regression. Same-or-higher quality
  // (e.g. a fresh exact scrape replacing an exact one) is not flagged.
  if (currentRank >= priorRank) return null;

  // Require the follower value to have actually changed/decreased — a stable
  // number whose label merely changed is noise we don't surface here.
  const currentValue = safeNumber(current.followers);
  const priorValue = safeNumber(priorEntry.followers);
  if (currentValue === priorValue) return null;
  // A current value of 0 (or non-positive) is a failed/empty scrape, NOT a
  // genuine provenance regression — firing a "dropped to 0" anomaly here would
  // be misleading. The lower-quality source only matters when it carries a real
  // positive number that replaced a known-exact one.
  if (!(currentValue > 0)) return null;

  const plat = _platformLabel(platform);
  const valueStr = currentValue.toLocaleString('en-US');
  const priorStr = priorValue.toLocaleString('en-US');
  const title = `${plat} exact follower count lost`;
  const body =
    `We lost the exact follower number for ${plat} — it was ${priorStr} ` +
    `(source: ${priorSource}) and is now ${valueStr} (source: ${currentSource}, ` +
    `a rounded/lower-quality value). Verify before trusting this number as fact.`;

  return {
    platform,
    metric: 'followers',
    currentValue,
    mean: priorValue,
    stddev: 0,
    zScore: 0,
    score: +(priorRank - currentRank).toFixed(2),
    direction: 'drop',
    changePercent: percentChange(priorValue, currentValue),
    detectionMethod: 'provenance_regression',
    priorSource,
    currentSource,
    kind: 'Drop',
    title,
    body,
  };
}

/**
 * Detect anomalies across all platforms and metrics.
 * Flags any metric where |z-score| > threshold (default 2.0), plus
 * follower-provenance regressions (a current rounded value contradicting a
 * prior exact/graph/manual snapshot).
 *
 * Each anomaly carries BOTH the analytic fields (metric/zScore/direction/…)
 * for downstream math AND the renderer-facing { kind, title, body, platform }
 * the dashboard insight card renders.
 *
 * @param {Object} latestData - { platform: { followers, engagement_rate, ... } }
 * @param {Object} historyByPlatform - { platform: [{ followers, ... }, ...] }
 * @param {number} threshold - z-score threshold (default 2.0)
 * @returns {Array<{ platform, metric, currentValue, mean, stddev, zScore, direction, kind, title, body }>}
 */
function detectAnomalies(latestData, historyByPlatform, threshold = 2.0) {
  const FLAT_BASELINE_JUMP_THRESHOLD = 0.10; // 10% vs mean when baseline variance is 0
  const anomalies = [];
  const metrics = ['followers', 'avg_likes_recent', 'avg_comments_recent', 'avg_views_recent', 'engagement_rate'];

  for (const [platform, current] of Object.entries(latestData)) {
    const history = historyByPlatform[platform];
    if (!history || history.length < 5) continue; // need minimum data

    for (const metric of metrics) {
      const currentValue = safeNumber(current[metric]);
      if (currentValue === 0) continue;

      const values = history.map((h) => safeNumber(h[metric])).filter((v) => v > 0);
      if (values.length < 5) continue;

      const m = mean(values);
      const sd = stddev(values);

      if (sd === 0) {
        // Flat baseline fallback — if current differs from the last observed value,
        // compute a percent change against the mean.
        const lastHistoricalValue = safeNumber(history[history.length - 1][metric]);
        if (currentValue !== lastHistoricalValue) {
          const pct = Math.abs(currentValue - m) / Math.max(m, 1);
          if (pct >= FLAT_BASELINE_JUMP_THRESHOLD) {
            anomalies.push(_withDescription({
              platform,
              metric,
              currentValue,
              mean: +m.toFixed(2),
              stddev: 0,
              zScore: 0,
              score: +pct.toFixed(4),
              direction: currentValue > m ? 'spike' : 'drop',
              changePercent: percentChange(m, currentValue),
              detectionMethod: 'flat_baseline_jump',
            }));
          }
        }
        continue;
      }

      const z = zScore(currentValue, m, sd);

      if (Math.abs(z) > threshold) {
        anomalies.push(_withDescription({
          platform,
          metric,
          currentValue,
          mean: +m.toFixed(2),
          stddev: +sd.toFixed(2),
          zScore: +z.toFixed(2),
          score: +Math.abs(z).toFixed(2),
          direction: z > 0 ? 'spike' : 'drop',
          changePercent: percentChange(m, currentValue),
          detectionMethod: 'zscore',
        }));
      }
    }

    // --- Follower-provenance regression (Gap B) ---
    // Separate from the z-score path: a pure provenance regression (e.g. the
    // exact 13,659 we had last week is now only the rounded "13K"=13,000) is a
    // tiny magnitude change that never trips the z-score threshold, yet it means
    // we LOST the exact follower number and the current value is no longer
    // trustworthy as fact. We detect it directly from `followers_source`.
    //
    // Input contract (verified against the caller ai-ipc.js -> context-service
    // loadAccountData -> analytics-store loadLatestData/loadHistory): both the
    // latest snapshot and each history row are the raw persisted entry, and
    // normalize.js carries `followers_source` onto that entry when the scraper
    // emitted it. So this activates on real data — no mock-and-flag needed.
    const provAnomaly = _detectProvenanceRegression(platform, current, history);
    if (provAnomaly) anomalies.push(provAnomaly);
  }

  // Sort by severity (highest score first, z-score based anomalies first when tied)
  anomalies.sort((a, b) => {
    const aSev = a.detectionMethod === 'zscore' ? Math.abs(a.zScore) : a.score;
    const bSev = b.detectionMethod === 'zscore' ? Math.abs(b.zScore) : b.score;
    return bSev - aSev;
  });
  return anomalies;
}

// --- Loaders ---

/**
 * Load the latest snapshot + per-platform history for an account. This is the
 * non-LLM half of the retired `ai/services/context-service.js` loadAccountData();
 * the post index it also returned is not used by anomaly detection, so it is
 * not loaded here.
 */
function loadAccountData(accountId) {
  const s = store();
  const latestData = s.loadLatestData(accountId);
  const historyByPlatform = {};
  for (const platform of Object.keys(latestData)) {
    historyByPlatform[platform] = s.loadHistory(accountId, platform);
  }
  return { latestData, historyByPlatform };
}

module.exports = {
  detectAnomalies,
  loadAccountData,
};
