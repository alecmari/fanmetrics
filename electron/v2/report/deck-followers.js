'use strict';

// report/deck-followers.js — the Followers board (deck-17, unit U4).
// docs/v5-redesign/DECK-MEETING-ORDER-17.md, slide 10 `followers-board`.
//
// One row per PLATFORM that holds follower (or subscriber) readings: the
// current count, the change over the brief week, the usual weekly change (the
// median of the last 8 week-to-week changes, presentation/usual.js), and a
// verdict above / usual / below. A platform with several accounts (two
// Instagram personas) shows its primary account here; the per-name
// `followers:<name>` slides stay the drill-down for the rest.
//
// READ SIDE ONLY. Readings come from daily_snapshots through the corrections
// seam (_effective-snapshots), the same source and the same Rule W / usual the
// weekly brief judges with, so a row can never disagree with the brief.
//
// HONESTY
//   · counts are NEVER summed across platforms (no total field exists);
//   · a row whose reading is stale (not read this week) or not comparable
//     carries the deck's EXCLUDED_STATUS word, `dimmed: true`, and a `null`
//     change — absent is never 0;
//   · "usual" needs 4 weekly changes; with fewer the row says so and has no
//     verdict (verdict null), it never invents one;
//   · owner-hidden spans (chart_hidden_spans) are dropped from the readings
//     BEFORE the comparison, so change, usual, verdict and bar all agree with
//     the followers slides; rows still carry `points` and `accountKey`.
//
// Contract: build(db, doc, brief, ctx) → [slide] | [{ skip }].

const { snapshotsFrom, correctedCol, isCorrected } = require('../read-models/_effective-snapshots');
const U = require('../read-models/presentation/usual');
const W = require('../read-models/presentation/usual-words');
const { measureFor, measureNoun } = require('../read-models/presentation/audience-change');

const LOOKBACK_DAYS = 200;      // same series reach as the weekly brief
const POINTS_DAYS = 84;         // 12 weeks of stored points per row
const MS_DAY = 86400000;
const MINUS = '−';
const APPROX = '≈ ';

// Mirrors weekly-brief-read-model AUDIENCE_ROUNDING.
const ROUNDING = Object.freeze({ youtube: 'sig3', youtubemusic: 'k_display' });

// Social order first (the brief's SOCIAL_ORDER), then the streaming services.
const PLATFORM_ORDER = Object.freeze(['instagram', 'tiktok', 'youtube', 'facebook', 'twitch', 'soundcloud', 'youtubemusic', 'spotify', 'amazon']);

// The deck's own words for an excluded reading (deck.js EXCLUDED_STATUS). The
// deck's table wins when it is exported; this copy is the fallback.
const STATUS_FALLBACK = Object.freeze({
  'not-read-recently': 'No recent reading',
  'unconfirmed-drop': 'Count changed; no comparison yet',
  'basis-changed': 'Count changed; no comparison yet',
  'prior-too-old': 'Earlier reading too old to compare',
  'first-reading': 'First reading; no comparison yet',
  'too-recent': 'Earlier reading too recent to compare',
  'restated': 'Count restated; no comparison yet',
  'no-reading': 'No reading',
});

function excludedStatus() {
  try {
    const d = require('./deck');
    if (d && d.EXCLUDED_STATUS) return d.EXCLUDED_STATUS;
  } catch (_) { /* fall back */ }
  return STATUS_FALLBACK;
}

function _day(v) {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v == null ? '' : v));
  return m ? m[1] : null;
}
function _addDays(day, n) {
  const t = Date.parse(day + 'T12:00:00Z');
  return Number.isFinite(t) ? new Date(t + n * MS_DAY).toISOString().slice(0, 10) : null;
}
function _num(v) { return typeof v === 'number' && Number.isFinite(v) ? v : null; }
function _base(key, baseCol) {
  const b = String(baseCol || key || '').toLowerCase().replace(/_\d+$/, '');
  return b || String(key || '').replace(/_\d+$/, '');
}
function _signed(n) { return _num(n) == null ? null : W.wSigned(n); }
function _clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }

/** "Sep 29 – Oct 5" for the brief week. */
function _weekText(from, to) {
  const a = _day(from); const b = _day(to);
  if (!a || !b) return null;
  const ry = Number(b.slice(0, 4));
  return a.slice(0, 7) === b.slice(0, 7)
    ? W.wDay(a, ry) + '–' + Number(b.slice(8, 10))
    : W.wDay(a, ry) + ' – ' + W.wDay(b, ry);
}

function _readSeries(db, accountId, platformKey, since, until) {
  try {
    return db.prepare(`SELECT s.snapshot_date AS d, s.scraped_at AS a, s.followers AS v, s.followers_source AS src, ${correctedCol(db, 's')} AS corrected_metrics
        FROM ${snapshotsFrom(db, 's')}
       WHERE s.account_id = ? AND s.platform_key = ? AND s.followers IS NOT NULL
         AND s.snapshot_date >= ? AND s.snapshot_date <= ?
       ORDER BY s.snapshot_date`).all(accountId, platformKey, since, until)
      .map((r) => ({ date: _day(r.d), at: r.a, value: r.v, source: r.src == null ? null : r.src, corrected: isCorrected(r, 'followers') }))
      .filter((p) => p.date && _num(p.value) != null);
  } catch (_) {
    return [];
  }
}

function _accountsOf(db, accountId, until) {
  try {
    const keys = db.prepare(`SELECT DISTINCT s.platform_key AS k, s.base_platform AS b
        FROM ${snapshotsFrom(db, 's')} WHERE s.account_id = ? AND s.followers IS NOT NULL AND s.snapshot_date <= ?`)
      .all(accountId, until);
    const prim = new Map(db.prepare(`SELECT ap.platform_key AS k, COALESCE(p.is_primary, 1) AS pr
        FROM account_platforms ap LEFT JOIN personas p ON p.id = ap.persona_id
       WHERE ap.account_id = ?`).all(accountId).map((r) => [r.k, !!r.pr]));
    return keys.map((r) => ({ key: r.k, base: _base(r.k, r.b), primary: prim.has(r.k) ? prim.get(r.k) : true }));
  } catch (_) {
    return [];
  }
}

// Live owner-hidden spans (chart_hidden_spans, shown_at IS NULL) for one
// account, keyed by platform_key. Readings inside a span are dropped BEFORE any
// comparison, so the change, the usual, the verdict and the bar all agree with
// what the followers slides draw.
function _hiddenSpans(db, accountId) {
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chart_hidden_spans'").get()) return [];
    return db.prepare('SELECT platform_key AS k, from_day AS a, to_day AS b FROM chart_hidden_spans WHERE account_id = ? AND shown_at IS NULL')
      .all(accountId).map((r) => ({ key: r.k, from: _day(r.a), to: _day(r.b) })).filter((r) => r.key && r.from && r.to);
  } catch (_) {
    return [];
  }
}

// The usual zone, drawn from the SAME judge that sets the verdict: probe the
// judgement across the scale with a synthetic exact reading and keep the
// stretches that read "not unusual". Returns [{lo, hi}] clipped to [dLo, dHi].
function _usualZone(cmp, usual, dLo, dHi) {
  const N = 160;
  const usualAt = (x) => {
    const c = { ...cmp, ok: true, perWeek: x, perWeekLo: x, perWeekHi: x };
    const j = U.judge(c, usual);
    return !(j && j.known && j.unusual);
  };
  const out = [];
  let start = null;
  for (let i = 0; i <= N; i += 1) {
    const x = dLo + (dHi - dLo) * i / N;
    const inside = usualAt(x);
    if (inside && start == null) start = x;
    if (!inside && start != null) { out.push({ lo: start, hi: dLo + (dHi - dLo) * (i - 1) / N }); start = null; }
  }
  if (start != null) out.push({ lo: start, hi: dHi });
  return out;
}

function _reasonFor(cmp, n) {
  if (cmp.reason === 'no_readings') return 'no-reading';
  if (cmp.reason === 'source_changed' || cmp.reason === 'method_seam' || cmp.reason === 'window_changed') return 'basis-changed';
  if (cmp.reason === 'too_little_history') return n < 2 ? 'first-reading' : 'too-recent';
  if (cmp.gap) return 'prior-too-old';
  return 'no-reading';
}

function _row(db, accountId, acct, week, status, hidden) {
  const until = week.to;
  const since = _addDays(until, -LOOKBACK_DAYS);
  const spans = (hidden || []).filter((h) => h.key === acct.key);
  const all = _readSeries(db, accountId, acct.key, since, until);
  const pts = spans.length ? all.filter((p) => !spans.some((h) => p.date >= h.from && p.date <= h.to)) : all;
  const hiddenDropped = all.length - pts.length;
  if (!pts.length) return null;
  const rounding = ROUNDING[acct.base] || null;
  const opts = { kind: 'audience', rounding, endDate: until };
  const cmp = U.weeklyComparison(pts, opts);
  const usual = U.usualFor(pts, opts);
  const newest = cmp.new || { value: pts[pts.length - 1].value, date: pts[pts.length - 1].date, step: 0 };
  const measure = measureFor(acct.base, 'follower');
  const noun = measureNoun(measure, 2);
  const readThisWeek = newest.date >= week.from;
  const rounded = !!(newest.step > 0);
  const valueText = (rounded ? APPROX : '') + W.wCount(newest.value);
  const throughText = 'through ' + W.wDay(newest.date, Number(until.slice(0, 4)));

  let reason = null;
  if (!readThisWeek) reason = 'not-read-recently';
  else if (!cmp.ok) reason = _reasonFor(cmp, pts.length);
  else if (cmp.gap) reason = 'prior-too-old';
  const excluded = !!reason;

  const usualOk = !!usual.ok && _num(usual.median) != null;
  const usualMed = usualOk ? usual.median : null;
  let verdict = null;
  if (!excluded && usualOk) {
    const j = U.jumpCheck(pts, opts).judgement;
    if (j && j.known && j.unusual) verdict = cmp.perWeek > usualMed ? 'above' : 'below';
    else verdict = 'usual';
  }
  const VERDICT_TEXT = { above: 'Above usual', usual: 'Usual', below: 'Below usual' };

  const change = excluded ? null : cmp.change;
  const perWeek = excluded ? null : cmp.perWeek;
  // Bar geometry (the renderer computes nothing). One axis per row, from the
  // hull of zero, this week's move and the usual median (padded); a platform's
  // count is never set against another's. Positions are percent of the track.
  // `bands` is the usual zone, probed from the verdict's own judge, so a fill
  // that ends inside a band always carries the "Usual" chip.
  let barPct = null; let usualPct = null;
  let geo = null;
  if (!excluded && perWeek != null) {
    const pts3 = [0, perWeek, usualOk ? usualMed : 0];
    let dLo = Math.min(...pts3); let dHi = Math.max(...pts3);
    const pad = Math.max((dHi - dLo) * 0.18, 1);
    dLo = dLo < 0 ? dLo - pad : 0; dHi += pad;
    const span = (dHi - dLo) || 1;
    const at = (x) => _clamp((x - dLo) / span * 100, 0, 100);
    const zones = usualOk ? _usualZone(cmp, usual, dLo, dHi) : [];
    geo = {
      zeroPct: at(0),
      fillFrom: at(Math.min(0, perWeek)),
      fillTo: at(Math.max(0, perWeek)),
      tickPct: usualOk ? at(usualMed) : null,
      bands: zones.map((z) => ({ from: at(z.lo), to: at(z.hi) })).filter((z) => z.to - z.from > 0.2),
    };
    const half = Math.max(Math.abs(perWeek), usualOk ? Math.abs(usualMed) : 0, 1) * 1.25;
    barPct = _clamp(perWeek / half * 100, -100, 100);
    usualPct = usualOk ? _clamp(usualMed / half * 100, -100, 100) : null;
  }
  const spanDays = !excluded ? cmp.days : null;
  const spanText = spanDays == null ? null : (spanDays === 7 ? 'over 7 days' : 'over ' + spanDays + ' days');
  const platName = W.platformName(acct.base) || acct.base;
  const compareText = !excluded && cmp.base
    ? 'Compared with ' + W.wDay(cmp.base.date, Number(until.slice(0, 4))) + ' (' + W.wCount(cmp.base.value) + ')'
    : null;
  const usualText = usualOk
    ? 'Usual week: ' + _signed(usualMed) + ' (last ' + usual.k + ' weeks, ' + _signed(usual.lo) + ' to ' + _signed(usual.hi) + ')'
    : 'Usual week: not enough history yet (' + usual.k + ' of ' + usual.need + ')';
  const sinceDay = _addDays(until, -POINTS_DAYS);

  return {
    platform: acct.base,
    platformName: platName,
    accountKey: acct.key,
    noun,
    value: newest.value,
    valueText,
    rounded,
    asOf: newest.date,
    throughText,
    change,
    changeText: change == null ? null : _signed(change),
    perWeek,
    spanDays,
    spanText,
    dir: change == null ? 'none' : change > 0 ? 'up' : change < 0 ? 'down' : 'flat',
    usual: {
      ok: usualOk,
      median: usualMed,
      medianText: usualOk ? _signed(usualMed) : null,
      lo: usualOk ? usual.lo : null,
      hi: usualOk ? usual.hi : null,
      k: usual.k,
      need: usual.need,
    },
    verdict,
    verdictText: verdict ? VERDICT_TEXT[verdict] : null,
    barPct,
    usualPct,
    geo,
    hiddenNote: hiddenDropped ? 'Days you hid on charts are left out' : null,
    dimmed: excluded,
    excludedReason: reason,
    statusText: reason ? (status[reason] || 'No comparison yet') : null,
    infoText: [compareText, usualText, hiddenDropped ? 'Days you hid on charts are left out' : null].filter(Boolean).join('. ') || usualText,
    points: pts.filter((p) => p.date >= sinceDay).map((p) => (p.corrected ? { date: p.date, value: p.value, source: p.source, corrected: true } : { date: p.date, value: p.value, source: p.source })),
    otherAccounts: 0,
    _latest: newest.value,
    _primary: acct.primary,
  };
}

function build(db, doc, brief, ctx) {
  const accountId = ctx && ctx.accountId;
  const wk = brief && brief.week;
  const from = wk && _day(wk.from); const to = wk && _day(wk.to);
  if (!db || !accountId || !from || !to) return [{ skip: 'Followers: no week to compare.', title: 'Followers board' }];
  const status = excludedStatus();
  const week = { from, to };

  // One row per platform: the primary account (largest count on a tie).
  const byBase = new Map();
  const hidden = _hiddenSpans(db, accountId);
  for (const acct of _accountsOf(db, accountId, to)) {
    const row = _row(db, accountId, acct, week, status, hidden);
    if (!row) continue;
    const list = byBase.get(acct.base) || [];
    list.push(row);
    byBase.set(acct.base, list);
  }
  const rows = [];
  for (const list of byBase.values()) {
    list.sort((a, b) => (Number(b._primary) - Number(a._primary)) || (b._latest - a._latest) || a.accountKey.localeCompare(b.accountKey));
    const top = list[0];
    top.otherAccounts = list.length - 1;
    rows.push(top);
  }
  const rank = (p) => { const i = PLATFORM_ORDER.indexOf(p); return i < 0 ? PLATFORM_ORDER.length : i; };
  rows.sort((a, b) => rank(a.platform) - rank(b.platform) || a.platform.localeCompare(b.platform));
  for (const r of rows) { delete r._latest; delete r._primary; }
  if (!rows.length) return [{ skip: 'Followers: no platform has a follower reading.', title: 'Followers board' }];

  const live = rows.filter((r) => !r.dimmed);
  const above = live.filter((r) => r.verdict === 'above').length;
  const below = live.filter((r) => r.verdict === 'below').length;
  return [{
    key: 'followers-board', kind: 'followers-board', title: 'Followers by platform',
    headline: 'Followers by platform',
    weekText: _weekText(from, to),
    rows,
    counts: { rows: rows.length, live: live.length, excluded: rows.length - live.length, above, below },
    note: 'Each platform is compared with its own usual week; counts are never added across platforms.',
  }];
}

module.exports = { build, LOOKBACK_DAYS, PLATFORM_ORDER, _STATUS: STATUS_FALLBACK };
