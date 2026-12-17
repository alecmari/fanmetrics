'use strict';

// read-models/account-window-stats-read-model.js — Z1, the platforms' own
// window figures (1.9 Plan F, task 9).
//
//   loadAccountWindowStats(db, { accountId, platformKey = null, history = false })
//     → { available, platforms: [{ platformKey, label, periods: [{ period, periodLabel, figures }] }] }
//
// account_window_stats (migration 061) holds the account-level figures a
// capture already carried: Spotify's 7-day / 28-day / 12-month account stats,
// Apple's average daily listeners, radio spins and purchases, and Pandora's
// per-window streams, listeners, thumbs and station adds
// (electron/sync-import/capture-extras.js accountWindowRows).
//
// Each figure is the newest capture per (platform_key, period, metric), as the
// platform reported it: `previous` and `changePct` are the platform's own
// stored figures and this model computes no change. Missing stays null with a
// reason. A daily line is passed on only where one is stored (only Pandora
// stores one today); an empty stored line is `series: null` with
// seriesReason 'not-given', never an empty chart. A rounded service
// (isRoundedService) gets no change and its series is labelled rounded.
// Read-only. Returns no colour.

const { sourceFactsForWindowStat, peerLabels } = require('./presentation/source-facts');
const { streamingPlatformLabel, streamingPlatformOrder, isRoundedService } = require('./presentation/platform-registry');

// One label per metric the writer stores (capture-extras.js
// SPOTIFY_ACCOUNT_METRICS, APPLE_ACCOUNT_METRICS, pandoraAccountWindowRows).
// The order is the order a screen lists them in.
const METRIC_LABELS = Object.freeze({
  streams: 'Streams',
  listeners: 'Listeners',
  monthly_active_listeners: 'Monthly active listeners',
  streams_per_listener: 'Streams per listener',
  saves: 'Saves',
  playlist_adds: 'Playlist adds',
  followers: 'Followers',
  avg_daily_listeners: 'Average daily listeners',
  radio_spins: 'Radio spins',
  purchases: 'Purchases',
  thumbs: 'Thumbs up',
  station_adds: 'Station adds',
});
const METRIC_ORDER = Object.keys(METRIC_LABELS);

const PERIOD_LABELS = Object.freeze({
  last_7_days: 'Last 7 days',
  last_28_days: 'Last 28 days',
  last_12_months: 'Last 12 months',
});

const SERIES_REASON_TEXT = Object.freeze({ 'not-given': 'This platform gave the figure without a daily line' });
const CHANGE_REASON_TEXT = Object.freeze({
  'not-given': 'This platform gave no change for this window',
  'rounded-counts': 'This platform rounds its counts, so no change is shown',
});
// A neutral line a screen can end on whichever way the change went.
const CHANGE_NOTE = "The platform's own change against the window before";

function _hasTable(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}
function _num(v) { return v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v); }
function _day(v) { return v == null ? null : (/^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : null); }
function _sentence(s) {
  const t = String(s == null ? '' : s).replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
}

function metricLabel(metric) {
  return Object.hasOwn(METRIC_LABELS, metric) ? METRIC_LABELS[metric] : _sentence(metric);
}

// The stored label first; otherwise the window in words from source facts
// ("last 28 days" for Apple's 'l28'); otherwise the stored name in words.
function periodLabel(period, basis) {
  if (Object.hasOwn(PERIOD_LABELS, period)) return PERIOD_LABELS[period];
  if (basis) return basis.charAt(0).toUpperCase() + basis.slice(1);
  return _sentence(period);
}

const _PERIOD_DAYS = Object.freeze({ last_7_days: 7, last_28_days: 28, last_12_months: 365 });
function _periodRank(period) {
  if (Object.hasOwn(_PERIOD_DAYS, period)) return _PERIOD_DAYS[period];
  const m = /^(?:last_)?l?(\d+)(?:_?(days?|d|weeks?|months?|mo))?$/i.exec(String(period));
  if (m) {
    const n = Number(m[1]);
    const u = (m[2] || 'd').toLowerCase();
    return u.startsWith('w') ? n * 7 : (u.startsWith('m') ? n * 30 : n);
  }
  if (/^ytd$/i.test(period)) return 10000;
  if (/^(lifetime|ltd|all)$/i.test(period)) return 20000;
  return 30000;
}

// series_json → [{ day, value }] or null when nothing was stored. A point with
// no value stays a gap (value null), never 0.
function _series(json) {
  let list;
  try { list = JSON.parse(json || '[]'); } catch (_) { list = []; }
  if (!Array.isArray(list)) list = [];
  const out = [];
  for (const p of list) {
    const day = p && _day(p.date != null ? p.date : p.day);
    if (!day) continue;
    out.push({ day, value: _num(p.value) });
  }
  return out.length ? out : null;
}

function _figure(row, peerLabel) {
  const rounded = isRoundedService(row.platform_key);
  const facts = sourceFactsForWindowStat(row, { peerLabel });
  if (rounded) facts.precision = 'rounded';
  const series = _series(row.series_json);
  const value = _num(row.value_num);
  const previous = rounded ? null : _num(row.previous_num);
  const changePct = rounded ? null : _num(row.change_pct);
  const changeReason = rounded ? 'rounded-counts' : (changePct == null ? 'not-given' : null);
  return {
    metric: row.metric,
    label: metricLabel(row.metric),
    value,
    valueReason: value == null ? 'not-given' : null,
    previous,
    changePct,
    changeReason,
    changeReasonText: changeReason ? CHANGE_REASON_TEXT[changeReason] : null,
    changeNote: changePct == null ? null : CHANGE_NOTE,
    from: _day(row.from_date),
    to: _day(row.to_date),
    capturedAt: _day(row.captured_at),
    series,
    seriesReason: series ? null : 'not-given',
    seriesReasonText: series ? null : SERIES_REASON_TEXT['not-given'],
    seriesPrecision: series ? (rounded ? 'rounded' : 'exact') : null,
    sourceFacts: facts,
  };
}

function _historyPoint(row, peerLabel) {
  const f = _figure(row, peerLabel);
  return {
    capturedAt: f.capturedAt, value: f.value, previous: f.previous, changePct: f.changePct,
    changeReason: f.changeReason, from: f.from, to: f.to, sourceFacts: f.sourceFacts,
  };
}

function loadAccountWindowStats(db, { accountId, platformKey = null, history = false } = {}) {
  const none = { available: false, platforms: [] };
  if (!db || typeof accountId !== 'string' || !accountId || !_hasTable(db, 'account_window_stats')) return none;
  const binds = [accountId];
  let where = 'account_id = ?';
  if (platformKey != null) { where += ' AND platform_key = ?'; binds.push(String(platformKey)); }
  const rows = db.prepare(`SELECT platform_key, captured_at, period, from_date, to_date, metric, value_num,
                                  previous_num, change_pct, series_json, source_origin, payload_json
                             FROM account_window_stats
                            WHERE ${where}
                            ORDER BY platform_key, period, metric, captured_at, id`).all(...binds);
  if (!rows.length) return none;
  const peerLabel = peerLabels(db);

  // platform → period → metric → captures, oldest first.
  const byPlatform = new Map();
  for (const r of rows) {
    if (!byPlatform.has(r.platform_key)) byPlatform.set(r.platform_key, new Map());
    const periods = byPlatform.get(r.platform_key);
    if (!periods.has(r.period)) periods.set(r.period, new Map());
    const metrics = periods.get(r.period);
    if (!metrics.has(r.metric)) metrics.set(r.metric, []);
    metrics.get(r.metric).push(r);
  }

  const platforms = [];
  for (const [key, periods] of byPlatform) {
    const outPeriods = [];
    for (const [period, metrics] of periods) {
      const figures = [];
      for (const [, captures] of metrics) {
        const f = _figure(captures[captures.length - 1], peerLabel);
        if (history) f.history = captures.map((c) => _historyPoint(c, peerLabel));
        figures.push(f);
      }
      figures.sort((a, b) => {
        const ia = METRIC_ORDER.indexOf(a.metric);
        const ib = METRIC_ORDER.indexOf(b.metric);
        return (ia < 0 ? METRIC_ORDER.length : ia) - (ib < 0 ? METRIC_ORDER.length : ib) || a.metric.localeCompare(b.metric);
      });
      const basis = figures[0] ? figures[0].sourceFacts.basis : null;
      outPeriods.push({ period, periodLabel: periodLabel(period, basis), figures });
    }
    outPeriods.sort((a, b) => _periodRank(a.period) - _periodRank(b.period) || a.period.localeCompare(b.period));
    platforms.push({ platformKey: key, label: streamingPlatformLabel(key) || key, periods: outPeriods });
  }
  platforms.sort((a, b) => streamingPlatformOrder(a.platformKey) - streamingPlatformOrder(b.platformKey)
    || a.platformKey.localeCompare(b.platformKey));
  return { available: true, platforms };
}

module.exports = { loadAccountWindowStats, metricLabel, periodLabel, METRIC_LABELS, PERIOD_LABELS };
