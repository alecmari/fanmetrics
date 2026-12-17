// adapters/_shared/long-trends.js — release-18 insights (2026-10-26).
//
// The words for the dashboard read model's additive `longTrends` (electron/v2/
// read-models/_long-trends.js): one calm arrow and one sentence per metric —
// the last 90 days' average against the last 365 days'. Fitness's model:
//
//   · a metric shows only once it has 180 days of history (`ready`);
//   · neutral words and real numbers, never red; the arrow carries direction
//     by SHAPE (↑ ↓ →) so colour is never the only channel;
//   · a down arrow carries exactly ONE neutral suggestion.
//
// Pure: no DOM, no clock. Returns text; the view escapes it.

import { getPlatformMeta } from '../../lib.js';
import { fmtCount, MINUS } from '../../lib/passport-format.js';
import { pctText } from './finding-headline.js';

export const TREND_ARROWS = Object.freeze({ up: '↑', down: '↓', flat: '→' });

/** rateText(v) → "14" · "2.5" · "−3" · "0" (one decimal under 10, grouped). */
export function rateText(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  const a = Math.abs(n);
  const body = a >= 9.95 ? fmtCount(Math.round(a)) : (Math.round(a * 10) / 10).toString();
  if (body === '0') return '0';
  return (n < 0 ? MINUS : '') + body;
}

/**
 * accountName(m) → "@eliasthornemusic" · "Elias Thorne III" · null — which account
 * a row is about. An artist can have two accounts on one platform, so a row
 * that says only "TikTok followers" twice is two indistinguishable rows
 * (release-18 qf-numbers). The handle is the unique name; the custom label is
 * the fallback, and both are printed when they differ.
 */
export function accountName(m) {
  if (!m) return null;
  const user = typeof m.username === 'string' ? m.username.trim().replace(/^@+/, '') : '';
  const label = typeof m.label === 'string' ? m.label.trim() : '';
  const handle = user ? `@${user}` : '';
  if (handle && label && label.replace(/^@+/, '').toLowerCase() !== user.toLowerCase()) return `${label}, ${handle}`;
  return handle || label || null;
}

function metricName(m) {
  if (m.metric === 'posts') return 'Posts';
  const plat = getPlatformMeta(m.basePlatform || m.platformKey || '').name || m.platformKey || 'Account';
  const acct = accountName(m);
  const who = acct ? ` (${acct})` : '';
  return m.metric === 'monthly_listeners' ? `${plat} monthly listeners${who}` : `${plat} followers${who}`;
}

// The figure each kind averages, and its unit words. A rate is printed in the
// largest unit at which the bigger of the two averages reaches 1 — a day (a
// week for posts), else a month, else a year — and both figures share that
// unit, so a dormant account reads "8 a year", never "0 a day … of 0 a day".
const UNIT_LADDER = Object.freeze({
  gauge: [['a day', 1], ['a month', 30], ['a year', 365]],
  flow: [['a week', 7], ['a month', 30], ['a year', 365]],
});

/** rateUnit(m) → [words, multiplier] shared by the sentence's two figures. */
export function rateUnit(m) {
  const ladder = UNIT_LADDER[m && m.kind === 'flow' ? 'flow' : 'gauge'];
  const r = Math.abs(Number(m && m.recent && m.recent.value) || 0);
  const b = Math.abs(Number(m && m.baseline && m.baseline.value) || 0);
  const big = Math.max(r, b);
  for (const step of ladder) if (big * step[1] >= 1) return step;
  return ladder[ladder.length - 1];
}

function rateFigure(m, v) {
  const [words, mult] = rateUnit(m);
  const n = Number(v) * mult;
  const t = rateText(n);
  if (t === '0' && Number(v) !== 0) return `about 0 ${words}`;
  return `${t} ${words}`;
}

// The recent figure: an exact zero says so in words.
function figure(m, v) {
  if (m.kind === 'level') return `${fmtCount(Math.round(v))} on average`;
  if (Number(v) === 0) return m.kind === 'flow' ? 'none' : 'no net change';
  return rateFigure(m, v);
}

function baselineFigure(m, v) {
  if (m.kind === 'level') return fmtCount(Math.round(v));
  return rateFigure(m, v);
}

/** The one suggestion a down arrow carries, by metric. */
export function trendSuggestion(m) {
  if (!m || m.direction !== 'down') return null;
  if (m.metric === 'posts') return 'One thing to try: a steady weekly schedule makes the next 90 days easier to compare.';
  const plat = getPlatformMeta(m.basePlatform || m.platformKey || '').name || 'this account';
  if (m.metric === 'monthly_listeners') return `One thing to try: check which release or playlist add lifted the stronger months on ${plat}.`;
  return `One thing to try: look at which ${plat} posts drew followers earlier in the year.`;
}

/**
 * trendSentence(m) → "Instagram followers: 14 a day over the last 90 days,
 * up 12% on the 365-day average of 12.5 a day." — or null when not ready.
 *
 * The baseline is named by its WINDOW (365 days, or the shorter history that
 * exists), never by the span between its first and last reading — the block's
 * kicker says "the last 365", and the sentence must agree with it. When the
 * recent average and the baseline have opposite signs (an account that was
 * gaining is now losing) a percent would read "down 213%"; the sentence then
 * states both figures and no percent.
 */
export function trendSentence(m) {
  if (!m || m.ready !== true || !m.recent || !m.baseline) return null;
  const name = metricName(m);
  const now = figure(m, m.recent.value);
  const days = Math.round(m.baseline.window || m.baseline.days || 365);
  const avg = `the ${days}-day average of ${baselineFigure(m, m.baseline.value)}`;
  const r = Number(m.recent.value);
  const b = Number(m.baseline.value);
  const flipped = Number.isFinite(r) && Number.isFinite(b) && ((r < 0 && b > 0) || (r > 0 && b < 0));
  // Nothing (or next to nothing) in the last 90 days against a real pace
  // over the year: say so in words. A percent here would print "no net change
  // … down 100%", which contradicts itself (release-18 qf-numbers).
  const recentNil = m.kind !== 'level' && Number.isFinite(r) && (r === 0 || /^about 0 /.test(now));
  if (m.direction !== 'flat' && recentNil && Number.isFinite(b) && b !== 0) {
    const lead = m.kind === 'flow' ? (r === 0 ? 'none' : 'close to none') : (r === 0 ? 'flat' : 'close to flat');
    const past = days >= 365 ? 'over the past year' : `over the last ${days} days`;
    return `${name}: ${lead} over the last 90 days, after about ${baselineFigure(m, b)} ${past}.`;
  }
  let cmp;
  if (m.direction === 'flat') cmp = m.small === true ? `close to ${avg}` : `in line with ${avg}`;
  else if (m.pct == null || flipped) cmp = `compared with ${avg}`;
  else cmp = `${m.direction} ${pctText(m.pct)} on ${avg}`;
  return `${name}: ${now} over the last 90 days, ${cmp}.`;
}

// The read model's compare rule (electron/v2/read-models/_long-trends.js
// compareAverages, absolute floor included), for the one trend the renderer
// rebuilds: a persona's posts.
function compareTwin(recent, baseline, flatPct, minChange = 0) {
  if (!Number.isFinite(recent) || !Number.isFinite(baseline)) return { direction: null, pct: null };
  const tiny = minChange > 0 && recent !== baseline && Math.abs(recent - baseline) < minChange;
  if (baseline === 0) {
    if (tiny) return { direction: 'flat', pct: null, small: true };
    return { direction: recent > 0 ? 'up' : recent < 0 ? 'down' : 'flat', pct: null };
  }
  const raw = ((recent - baseline) / Math.abs(baseline)) * 100;
  const pct = Math.round(raw * 10) / 10;
  if (tiny && Math.abs(raw) >= flatPct) return { direction: 'flat', pct, small: true };
  return { direction: Math.abs(raw) < flatPct ? 'flat' : raw > 0 ? 'up' : 'down', pct };
}

const DAY_MS = 86400000;
const dayMs = (d) => (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}/.test(d) ? Date.parse(`${d.slice(0, 10)}T00:00:00Z`) : NaN);

/**
 * postsTrendFor(raw, keys) → a posts metric over just these accounts, rebuilt
 * from the read model's per-account counts (`postsByKey`), or null when the
 * counts are absent or none of the accounts has posts. Same windows, same
 * 180-day rule, same flat band as the artist-wide row.
 */
export function postsTrendFor(raw, keys) {
  const pb = raw && raw.postsByKey && typeof raw.postsByKey === 'object' ? raw.postsByKey : null;
  const endMs = pb ? dayMs(pb.end) : NaN;
  if (!pb || !pb.keys || !Number.isFinite(endMs)) return null;
  const rules = (raw && raw.rules) || {};
  const recentDays = Number(rules.recentDays) || 90;
  const baselineDays = Number(rules.baselineDays) || 365;
  const minHistory = Number(rules.minHistoryDays) || 180;
  const flatPct = Number.isFinite(Number(rules.flatPct)) ? Number(rules.flatPct) : 5;
  // Posts over the 90-day window (the read model's FLAT_ABS.flow), per day.
  const flowAbs = rules.flatAbs && Number.isFinite(Number(rules.flatAbs.flow)) ? Number(rules.flatAbs.flow) : 3;
  let first = null;
  let recent = 0;
  let year = 0;
  for (const k of keys) {
    const c = pb.keys[k];
    if (!c || typeof c !== 'object') continue;
    if (c.first && (first == null || c.first < first)) first = c.first;
    recent += Number(c.recent) || 0;
    year += Number(c.year) || 0;
  }
  if (first == null) return null;
  const historyDays = Math.max(0, Math.round((endMs - dayMs(first)) / DAY_MS) + 1);
  const base = { id: 'posts:persona', metric: 'posts', kind: 'flow', platformKey: null, basePlatform: null, label: null, latest: null, historyDays };
  if (historyDays < minHistory) return { ...base, ready: false, reason: 'short-history', direction: null, pct: null };
  // Under a full year of history every post is inside the shorter window, so
  // the year's count IS the count over the history that exists.
  const span = Math.min(baselineDays, historyDays);
  const r = recent / recentDays;
  const b = year / span;
  return {
    ...base,
    ready: true,
    reason: null,
    anchor: pb.end,
    recent: { value: r, days: recentDays, window: recentDays, events: recent },
    baseline: { value: b, days: span, window: span, events: year },
    ...compareTwin(r, b, flatPct, flowAbs / recentDays),
  };
}

/**
 * scopeLongTrends(raw, { persona, personaOf, noPersona }) → `raw` narrowed to
 * one persona's accounts, for a view whose persona filter is applied over the
 * result (Explore > Audience). 'all' (or no persona) returns `raw` untouched.
 *   · an account metric stays when its account belongs to the persona
 *     (`personaOf(platformKey)`, the view's own map; unmapped = `noPersona`);
 *   · streaming (monthly listeners) is artist-level and always stays — the
 *     same rule the Followers over time panels follow;
 *   · the artist-wide posts row is replaced by the persona's own posts,
 *     rebuilt from `postsByKey`; without those counts it is dropped, never
 *     shown as if it were the persona's.
 */
export function scopeLongTrends(raw, { persona = 'all', personaOf = () => null, noPersona = null } = {}) {
  if (!raw || typeof raw !== 'object' || persona == null || persona === 'all') return raw;
  const metrics = Array.isArray(raw.metrics) ? raw.metrics : [];
  const mine = (pk) => {
    const p = personaOf(pk);
    return (p == null ? noPersona : p) === persona;
  };
  const kept = metrics.filter((m) => m && m.metric !== 'posts'
    && (m.metric === 'monthly_listeners' || (m.platformKey != null && mine(String(m.platformKey)))));
  const keys = raw.postsByKey && raw.postsByKey.keys ? Object.keys(raw.postsByKey.keys).filter(mine) : [];
  const posts = keys.length ? postsTrendFor(raw, keys) : null;
  const out = posts ? [posts, ...kept] : kept;
  return { ...raw, metrics: out, ready: out.some((m) => m && m.ready === true) };
}

/**
 * shapeLongTrends(raw, { limit }) → { ready, rows, hiddenCount, anchor }
 *   rows: [{ id, direction, arrow, sentence, suggestion }] — ready metrics only,
 *   the account-wide posts row first, then accounts by size (largest first).
 *   hiddenCount: metrics still short of 180 days (not drawn).
 * A missing or malformed `raw` reads as not ready, never a throw.
 */
export function shapeLongTrends(raw, { limit = 8 } = {}) {
  const metrics = raw && Array.isArray(raw.metrics) ? raw.metrics : [];
  const ready = metrics.filter((m) => m && m.ready === true && TREND_ARROWS[m.direction]);
  const hiddenCount = metrics.filter((m) => m && m.ready !== true).length;
  ready.sort((a, b) => {
    if ((a.metric === 'posts') !== (b.metric === 'posts')) return a.metric === 'posts' ? -1 : 1;
    return (Number(b.latest) || 0) - (Number(a.latest) || 0);
  });
  const rows = ready.slice(0, Math.max(0, limit)).map((m) => ({
    id: String(m.id || ''),
    direction: m.direction,
    arrow: TREND_ARROWS[m.direction],
    sentence: trendSentence(m),
    suggestion: trendSuggestion(m),
  })).filter((r) => r.sentence);
  return {
    ready: rows.length > 0,
    rows,
    more: Math.max(0, ready.length - rows.length),
    hiddenCount,
    anchor: raw && typeof raw.anchor === 'string' ? raw.anchor : null,
  };
}
