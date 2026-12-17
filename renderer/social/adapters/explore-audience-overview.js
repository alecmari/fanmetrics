// adapters/explore-audience-overview.js — release-18 Audience overview
// (owner-approved design change, 2026-10-26: the Apple Health "Summary →
// detail" pattern).
//
// The Audience screen opens on an OVERVIEW: a grid of tiles in three groups
// (Growth · People · Engagement), each tile one headline number and one
// finding sentence. A tile opens its section as its own detail page. This
// module turns the page model the sections already draw from (adapters/
// explore-audience-adapter.js buildAudiencePage + the raw audience record)
// into the tile view-models. Nothing here reads anything a section does not
// already read; no new number is invented.
//
// The finding sentences follow adapters/_shared/finding-headline.js:
//   · real numbers, never adjectives;
//   · whole-number percentages, one decimal under 10%;
//   · the period is always named;
//   · a rise from a tiny base is stated as numbers, not a percentage;
//   · not enough data → plain words ("No age data yet"), never a guess.
//
// Pure: no DOM, no clock, no fetch. Returns TEXT; the view escapes it.

import { fmtCount, fmtDay, APPROX, THIN } from '../lib/passport-format.js';
import { changePct, isTinyBase, pctText } from './_shared/finding-headline.js';
import { platformName } from './_shared/passport.js';
import { geoUnitWord, geoWindowWords } from './explore-audience-adapter.js';
import { AUD_DETAILS } from '../screens/explore/audience-tabs.js';

const approx = (rounded) => (rounded ? APPROX + THIN : '');
const day = (iso, o) => fmtDay(String(iso).slice(0, 10), o);

function newest(list) {
  let best = null;
  for (const v of list) if (typeof v === 'string' && v && (best == null || v > best)) best = v;
  return best;
}

function pName(platformKey) {
  return platformName(platformKey) || String(platformKey || '');
}

/** An empty or unread tile: plain words, no number, a quieter style. */
function quiet(id, words, { error = false } = {}) {
  return { id, state: error ? 'error' : 'empty', value: null, unit: '', finding: words, updated: null, spark: null };
}

/**
 * followerTotals(overTime) → the Followers figure the section's headline
 * states: the SUM of the window's first and last same-source readings of every
 * social follower panel whose change is measurable and whose first reading
 * falls in the window's opening stretch (screens/explore/audience/over-time.js
 * overTimeHeadline documents the rule). null when no panel qualifies.
 */
export function followerTotals(m) {
  if (!m || m.state !== 'ok' || !m.range || !m.range.from || !Array.isArray(m.groups)) return null;
  const fromMs = Date.parse(`${String(m.range.from).slice(0, 10)}T00:00:00Z`);
  const toMs = Date.parse(`${String(m.range.to || '').slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(fromMs)) return null;
  const spanDays = Number.isFinite(toMs) ? Math.max(1, (toMs - fromMs) / 86400000) : 90;
  const lateMs = Math.max(7, Math.round(spanDays * 0.15)) * 86400000;
  let now = 0;
  let then = 0;
  let n = 0;
  let rounded = false;
  for (const g of m.groups) {
    if (!g || g.kind === 'streaming') continue;
    for (const p of g.panels || []) {
      const w = p && p.window;
      if (!w || !w.ok || w.sourceChanged || p.noun !== 'followers' || !w.from || !w.to) continue;
      const at = Date.parse(`${String(w.from.date).slice(0, 10)}T00:00:00Z`);
      if (!Number.isFinite(at) || at > fromMs + lateMs) continue;
      const a = Number(w.from.n);
      const b = Number(w.to.n);
      if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
      then += a;
      now += b;
      n += 1;
      if (w.rounded) rounded = true;
    }
  }
  return n ? { now, then, n, rounded, from: String(m.range.from).slice(0, 10) } : null;
}

/**
 * changeWords({ now, then, period, o }) → "Up 0.4% since Jun 23" ·
 * "Down 2.1% …" · "Unchanged …" · "Grew from 172 to 4,930 …" — the tile form
 * of findingHeadline (the subject is the tile's title, so the sentence starts
 * at the verb). null without an honest base.
 */
export function changeWords({ now, then, period, fromText = '', toText = '' }) {
  const pct = changePct(now, then);
  if (pct == null || !period) return null;
  if (isTinyBase(now, then)) {
    return `Grew from ${fromText || fmtCount(Math.round(then))} to ${toText || fmtCount(Math.round(now))} ${period}`;
  }
  const txt = pctText(pct);
  if (txt === '0%') return `Unchanged ${period}`;
  return `${pct > 0 ? 'Up' : 'Down'} ${txt} ${period}`;
}

function followersTile(page, o) {
  const m = page.overTime;
  const g = page.growing;
  if (!m || m.state === 'unread') return quiet('followers', 'Couldn’t read the follower readings.', { error: true });
  if (m.state === 'empty') return quiet('followers', 'No account has two readings in this window yet');
  const t = followerTotals(m);
  if (!t) return quiet('followers', 'No follower change measured in this window yet');
  const period = `since ${day(t.from, o)}`;
  const words = changeWords({
    now: t.now, then: t.then, period,
    fromText: approx(t.rounded) + fmtCount(t.then), toText: approx(t.rounded) + fmtCount(t.now),
  }) || `Followers ${period}`;
  const across = t.n > 1 ? `, across ${t.n} accounts` : '';
  // Growing? folds in here: an unusual week is named, never a cause.
  const jumps = g && g.state === 'ok' && Array.isArray(g.jumps) ? g.jumps.length : 0;
  const jumpTail = jumps && g.interval && g.interval.to
    ? `; ${jumps} unusual ${jumps === 1 ? 'jump' : 'jumps'} in the week to ${day(g.interval.to, o)}`
    : '';
  return {
    id: 'followers',
    state: 'ok',
    value: approx(t.rounded) + fmtCount(t.now),
    unit: 'followers',
    finding: `${words}${across}${jumpTail}`,
    updated: m.anchor || page.anchor || null,
    spark: null,
  };
}

function listenersTile(page, o) {
  const m = page.listeners;
  if (!m || m.state === 'unread') return quiet('listeners', 'Couldn’t read the listener readings.', { error: true });
  const live = (m.tiles || []).filter((t) => !t.stale && !t.check && t.passport && t.passport.value && Number.isFinite(Number(t.passport.value.n)));
  if (m.state === 'empty' || !live.length) return quiet('listeners', 'No listener gauge with a recorded window yet');
  const lead = live.slice().sort((a, b) => Number(b.passport.value.n) - Number(a.passport.value.n))[0];
  const period = lead.passport.period && lead.passport.period.label ? String(lead.passport.period.label).toLowerCase() : null;
  const asOf = lead.lastCaptured ? day(lead.lastCaptured, o) : null;
  const others = (m.tiles || []).length - 1;
  const when = period && asOf ? `, ${period} to ${asOf}` : (asOf ? `, read ${asOf}` : '');
  return {
    id: 'listeners',
    state: 'ok',
    value: fmtCount(lead.passport.value.n),
    unit: 'listeners',
    finding: `${lead.name}${when}${others > 0 ? `; ${others} more ${others === 1 ? 'service' : 'services'}, never added together` : ''}`,
    updated: newest((m.tiles || []).map((t) => t.lastCaptured)),
    spark: lead.spark && lead.sparkWindow ? { series: lead.spark, window: lead.sparkWindow, value: lead.passport.value.n } : null,
  };
}

function trendsTile(page) {
  const lt = page.longTrends;
  if (!lt || lt.ready !== true || !Array.isArray(lt.rows) || !lt.rows.length) {
    return quiet('trends', 'No trend yet: a metric needs 180 days of history');
  }
  const count = { up: 0, flat: 0, down: 0 };
  for (const r of lt.rows) if (count[r.direction] != null) count[r.direction] += 1;
  const parts = [];
  if (count.up) parts.push(`${count.up} up`);
  if (count.flat) parts.push(`${count.flat} steady`);
  if (count.down) parts.push(`${count.down} down`);
  const total = lt.rows.length + (Number(lt.more) || 0);
  return {
    id: 'trends',
    state: 'ok',
    value: fmtCount(total),
    unit: total === 1 ? 'metric' : 'metrics',
    finding: `${parts.join(', ')}: last 90 days against last year`,
    updated: lt.anchor || null,
    spark: null,
  };
}

function ageWords(label) {
  return String(label || '').replace(/-/g, '–');
}

function whoTile(page, o) {
  const w = page.who;
  if (!w || w.state === 'unread') return quiet('who', 'Couldn’t read the demographics record.', { error: true });
  if (w.state === 'empty') return quiet('who', 'No age data yet');
  const svc = pName(w.platformKey);
  const span = w.windowDays ? `last ${w.windowDays} days to ${day(w.to, o)}` : `capture of ${day(w.to, o)}`;
  const age = (w.ageLatest || []).filter((x) => x && x.pct != null)[0] || null;
  if (age) {
    return {
      id: 'who', state: 'ok', value: pctText(age.pct), unit: '',
      finding: `of ${svc} listeners are aged ${ageWords(age.label)}, ${span}`,
      updated: w.to || null, spark: null,
    };
  }
  const g = (w.gender || []).filter((x) => x && x.pct != null).sort((a, b) => b.pct - a.pct)[0] || null;
  if (g) {
    return {
      id: 'who', state: 'ok', value: pctText(g.pct), unit: '',
      finding: `of ${svc} listeners are ${String(g.label).toLowerCase()}, ${span}; no age data yet`,
      updated: w.to || null, spark: null,
    };
  }
  return quiet('who', 'No age data yet');
}

/** The service Where opens on: the chosen one, else Spotify, else the first. */
function whereLead(aud, geoPlat) {
  const plats = ((aud && aud.geo) || []).filter((p) => p && p.countries && p.cities
    && (p.countries.rows.length || p.cities.rows.length));
  return plats.find((p) => p.platformKey === geoPlat)
    || plats.find((p) => p.platformKey === 'spotify') || plats[0] || null;
}

function whereTile(aud, o, geoPlat) {
  if (!aud || aud.unread) return quiet('where', 'Couldn’t read the geography record.', { error: true });
  const cur = whereLead(aud, geoPlat);
  if (!cur) return quiet('where', 'No geography captured yet');
  const rows = (cur.countries.rows.length ? cur.countries.rows : cur.cities.rows)
    .filter((r) => r && Number.isFinite(Number(r.value)));
  const top = rows.slice().sort((a, b) => Number(b.value) - Number(a.value))[0] || null;
  if (!top) return quiet('where', 'No geography captured yet');
  const kind = cur.countries.rows.length ? 'country' : 'city';
  const period = kind === 'country' ? cur.countries.period : cur.cities.period;
  const span = geoWindowWords(period);
  const asOf = cur.capturedAt ? day(cur.capturedAt, o) : null;
  const when = span && asOf ? `, ${span} to ${asOf}` : (asOf ? `, captured ${asOf}` : '');
  const unit = geoUnitWord(cur.platformKey);
  return {
    id: 'where',
    state: 'ok',
    value: fmtCount(top.value),
    unit: unit === 'value' ? '' : unit,
    finding: `in ${top.name}, the top ${kind} on ${pName(cur.platformKey)}${when}`,
    updated: cur.capturedAt || null,
    spark: null,
  };
}

function arriveTile(aud, o) {
  const mix = aud && aud.sourceMix;
  if (!mix || mix.unread) return quiet('arrive', 'Couldn’t read the source mix.', { error: true });
  const plats = (mix.platforms || []).filter((p) => Array.isArray(p.windows) && p.windows.length);
  if (!plats.length) return quiet('arrive', 'No source mix captured yet');
  // The newest capture across the services that report a mix.
  const lead = plats.slice().sort((a, b) => (String(b.windows[b.windows.length - 1].capturedAt)
    > String(a.windows[a.windows.length - 1].capturedAt) ? 1 : -1))[0];
  const last = lead.windows[lead.windows.length - 1];
  const sum = (last.segments || []).reduce((n, s) => n + (Number(s.pct) || 0), 0);
  const top = (last.segments || []).filter((s) => Number(s.pct) > 0).sort((a, b) => b.pct - a.pct)[0] || null;
  if (!top || !(sum > 0)) return quiet('arrive', 'No source mix captured yet');
  return {
    id: 'arrive',
    state: 'ok',
    value: pctText(top.pct),
    unit: '',
    finding: `from ${top.source}, the largest source on ${pName(lead.platformKey)}, capture of ${day(last.capturedAt, o)}`,
    updated: newest(plats.flatMap((p) => p.windows.map((w) => (w && w.capturedAt ? String(w.capturedAt) : null)))),
    spark: null,
  };
}

function sayTile(aud, o) {
  const cm = aud && aud.comments;
  if (!cm || cm.unread) return quiet('say', 'Couldn’t read the comment record.', { error: true });
  const total = cm.totals && Number(cm.totals.comments);
  if (!total) return quiet('say', 'No comments captured yet');
  const g = cm.regulars;
  if (g && Number.isFinite(Number(g.people)) && g.to) {
    const regs = (Array.isArray(g.rows) ? g.rows.length : 0) + (Number(g.more) || 0);
    const span = `in the ${g.days || 90} days to ${day(g.to, o)}`;
    return {
      id: 'say',
      state: 'ok',
      value: fmtCount(g.people),
      unit: Number(g.people) === 1 ? 'person' : 'people',
      finding: `commented ${span}; ${fmtCount(regs)} on ${g.minPosts || 5} or more posts`,
      updated: g.to || null,
      spark: null,
    };
  }
  return {
    id: 'say',
    state: 'ok',
    value: fmtCount(total),
    unit: total === 1 ? 'comment' : 'comments',
    finding: `read over the last 12 months${cm.totals.postsWithComments ? `, on ${fmtCount(cm.totals.postsWithComments)} posts` : ''}`,
    updated: null,
    spark: null,
  };
}

/**
 * buildAudienceOverview(page, aud, { o, geoPlat }) →
 *   { updated, tiles: [{ id, group, title, key, state, value, unit, finding,
 *                        updated, spark }] }
 * One tile per AUD_DETAILS entry, in its order, ALWAYS — an empty section is a
 * quiet tile with plain words, never a missing one, so the grid never shifts.
 *   state  'ok' | 'empty' | 'error'
 *   value  the headline figure, already formatted ("1,351,114", "36%"), or null
 *   unit   the noun after it ("followers"), or ''
 *   finding one sentence: what the figure is, with its period named
 *   spark  { series, window, value } for components/chart-kernel.js renderSpark,
 *          only where the tile's figure IS that series' last reading
 */
export function buildAudienceOverview(page, aud, { o = {}, geoPlat = null } = {}) {
  const p = page || {};
  const by = {
    followers: () => followersTile(p, o),
    listeners: () => listenersTile(p, o),
    trends: () => trendsTile(p),
    who: () => whoTile(p, o),
    where: () => whereTile(aud, o, geoPlat),
    arrive: () => arriveTile(aud, o),
    say: () => sayTile(aud, o),
  };
  const tiles = AUD_DETAILS.map((d) => {
    let t;
    try {
      t = by[d.id] ? by[d.id]() : quiet(d.id, 'Nothing to show yet');
    } catch (_) {
      t = quiet(d.id, `Couldn’t read ${d.label.toLowerCase()}.`, { error: true });
    }
    return { ...t, id: d.id, group: d.group, title: d.label, key: d.key };
  });
  return {
    updated: newest([p.anchor].concat(tiles.map((t) => t.updated)).map((x) => (x ? String(x) : null))),
    tiles,
  };
}
