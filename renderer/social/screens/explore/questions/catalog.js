// screens/explore/questions/catalog.js — THE QUESTIONS LIBRARY: the twelve
// stored-data questions (owner-approved round 2, 2026-09-27;
// .sa-work/mocks/questions/QUESTIONS.md) and their pure shaping.
//
// THIS FILE IS PURE. No DOM, no `window.api`, no wall clock. Each question's
// `shape(src, ctx)` takes the payloads the EXISTING read-model channels return
// (loaders.js reads them; tests feed them straight from the read models on the
// frozen clone fixture) and returns one answer:
//
//   { id, status: 'ok' | 'empty' | 'unread',
//     fig, approx, unit, subject, win, sentence, method,
//     bars: [{ label, sub, v, fig }], series: [{ t, v }] | null, empty }
//
// HONESTY RULES, applied in every shaper below:
//   · absent is never 0 — a missing value leaves the row out (and the method
//     says so); a question with nothing to stand on returns status 'empty'
//     with a sentence saying why, never a zero figure;
//   · accounts are never added together; STREAMS across services are (owner
//     ruling 2026-10-12): one combined gain, each service over its own dates,
//     always printed with its per-service breakdown and what it covers;
//   · every window is named in words; a rounded source value carries ≈;
//   · timing is never read as cause.

import { fmtDay, fmtCount, fmtSigned, fmtPct } from '../../../lib/passport-format.js';
import { coverageWords, spanWords, spanBare, excludedWords, trackWords } from '../combined-gain-words.js';
import { baseStreamingPlatform, streamingPlatformLabel } from '../../../adapters/_shared/platform-registry.js';

export const QUESTION_GROUPS = Object.freeze([
  Object.freeze({ id: 'releases', label: 'Releases' }),
  Object.freeze({ id: 'audience', label: 'Audience' }),
  Object.freeze({ id: 'content', label: 'Content' }),
  Object.freeze({ id: 'pitching', label: 'Pitching' }),
]);

// ── small pure helpers ───────────────────────────────────────────────────────

const num = (v) => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
export function n0(v) {
  const n = num(v);
  return n === null ? '—' : fmtCount(Math.round(n));
}
export function signed(v) {
  const n = num(v);
  return n === null ? '—' : fmtSigned(Math.round(n));
}
/** A whole-number percent (the figure is a ratio of two measured values). */
export function pct0(v) {
  const n = num(v);
  return n === null ? '—' : String(Math.round(n)) + '%';
}
const day = (iso) => (iso ? fmtDay(String(iso).slice(0, 10)) : '—');
const clip = (t, n) => { const x = String(t == null ? '' : t).replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n - 1) + '…' : x; };
function dayNum(iso) {
  const t = Date.parse(String(iso || '').slice(0, 10) + 'T00:00:00Z');
  return Number.isFinite(t) ? Math.round(t / 86400000) : null;
}
function median(list) {
  const a = list.slice().sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}
const PLATFORM_NAMES = Object.freeze({
  instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube', facebook: 'Facebook', spotify: 'Spotify',
  twitch: 'Twitch', soundcloud: 'SoundCloud', youtubemusic: 'YouTube Music', amazon: 'Amazon Music',
  pandora: 'Pandora', applemusic: 'Apple Music', x: 'X', threads: 'Threads',
  dailyplaylists: 'Daily Playlists', submithub: 'SubmitHub', groover: 'Groover',
});
export function basePlatform(key) { return String(key || '').toLowerCase().replace(/_\d+$/, ''); }
export function platformName(key) { const b = basePlatform(key); return PLATFORM_NAMES[b] || (b ? b[0].toUpperCase() + b.slice(1) : 'Unknown'); }
function accountName(key, handle) {
  const raw = handle == null ? '' : String(handle).trim();
  const h = !raw || /[/?]/.test(raw) ? '' : (/\s/.test(raw) ? ' · ' + raw : ' @' + raw.replace(/^@/, ''));
  return platformName(key) + h;
}
const FAN = (i) => 'Fan ' + (i < 26 ? String.fromCharCode(65 + i) : String(i + 1));

function base(id) {
  return { id, status: 'ok', fig: null, approx: false, unit: '', subject: '', win: '', sentence: '', method: '', bars: [], series: null, empty: '' };
}
function empty(id, why, method = '') { return { ...base(id), status: 'empty', empty: why, sentence: why, method }; }
function unread(id) { return { ...base(id), status: 'unread', empty: 'This could not be read on this Mac just now. That is a failed read, not an empty answer.' }; }

// ── Releases ────────────────────────────────────────────────────────────────

// numbers-17 U5 (owner ruling 2026-10-12): a release's streams are ONE combined
// figure (each service's gain over ITS OWN two readings, added by the
// discography read model: `combinedGain`) with the per-service breakdown
// (`lifetimeByPlatform`) printed beside it. Spotify's own 7-day figure is never
// used here. Nothing is added in this file: it reads the read model's totals.

const plural = (n, one, many) => (n === 1 ? one : many);

/** "across 4 of 5 services" / "across 5 services" from a {n, of} coverage, or ''. */
const coverPhrase = (cov) => (cov ? coverageWords(cov.n, cov.of) : '');

/**
 * The per-service rows of a release (read model `lifetimeByPlatform`), folded
 * through the shared registry so apple ≡ applemusic is ONE service: a duplicate
 * is dropped (the one with the larger lifetime wins), never added.
 */
function servicesOf(rel) {
  const by = Array.isArray(rel && rel.lifetimeByPlatform) ? rel.lifetimeByPlatform : [];
  const map = new Map();
  for (const w of by) {
    if (!w || !w.platform) continue;
    const key = baseStreamingPlatform(w.platform);
    const row = {
      platform: key,
      label: streamingPlatformLabel(key) || String(w.platform),
      gain: w.included === false ? null : num(w.gain),
      lifetime: num(w.lifetime),
      dataThrough: w.dataThrough ? String(w.dataThrough).slice(0, 10) : null,
      spanDays: num(w.spanDays),
      spanMin: num(w.spanDays) !== null ? num(w.spanDays) : num(w.spanMinDays),
      spanMax: num(w.spanDays) !== null ? num(w.spanDays) : num(w.spanMaxDays),
      own7d: w.spotifyOwn7d && num(w.spotifyOwn7d.value) !== null ? num(w.spotifyOwn7d.value) : null,
      from: w.fromDate ? String(w.fromDate).slice(0, 10) : null,
      to: w.toDate ? String(w.toDate).slice(0, 10) : null,
      why: w.excludedReason || w.noGainReason || null,
    };
    const prev = map.get(key);
    if (!prev || (row.lifetime || 0) > (prev.lifetime || 0)) map.set(key, row);
  }
  return Array.from(map.values());
}

/** The combined streams of a release row, or null when it has no measured gain. */
function gainOf(rel) {
  const cg = rel && rel.combinedGain && typeof rel.combinedGain === 'object' ? rel.combinedGain : null;
  let gain = cg ? num(cg.gain) : null;
  if (gain === null) return null;
  const svcs = servicesOf(rel);
  // The headline always equals its printed breakdown: when the payload's total
  // disagrees with the folded per-service gains (a duplicate Apple key), the
  // folded sum wins.
  const incl = svcs.filter((x) => x.gain !== null);
  let coverage = cg.coverage;
  let perWeek = num(cg.perWeek);
  let priorLifetime = num(cg.priorLifetime);
  if (incl.length) {
    const sum = incl.reduce((n, x) => n + x.gain, 0);
    if (sum !== gain) {
      // Payload and breakdown disagree: rebuild the WHOLE combined block from
      // the folded services so headline, coverage, rate and share describe one set.
      gain = sum;
      coverage = { n: incl.length, of: Math.max(svcs.length, incl.length) };
      perWeek = incl.every((x) => x.spanMin) ? incl.reduce((n, x) => n + (x.gain * 7) / x.spanMin, 0) : null;
      priorLifetime = incl.every((x) => x.lifetime !== null) ? incl.reduce((n, x) => n + (x.lifetime - x.gain), 0) : null;
    }
  }
  const rng = cg.spanRange && typeof cg.spanRange === 'object' ? cg.spanRange : null;
  return {
    gain,
    perWeek,
    priorLifetime,
    from: cg.fromDate ? String(cg.fromDate).slice(0, 10) : null,
    to: cg.toDate ? String(cg.toDate).slice(0, 10) : null,
    cover: coverPhrase(coverage),
    span: rng ? spanWords(rng.min, rng.max) : '',
    spanMin: rng ? num(rng.min) : null,
    spanMax: rng ? num(rng.max) : null,
    tracks: trackWords(cg.tracks),
    services: svcs,
    included: svcs.filter((x) => x.gain !== null),
    left: svcs.filter((x) => x.gain === null),
  };
}

/** "Spotify +1,324 (8 days) · YouTube Music +300 (7 days)" — the per-service breakdown. */
function breakdownText(g, { max = 99, withSpan = true } = {}) {
  const inc = g.included.slice().sort((a, b) => b.gain - a.gain);
  const parts = inc.slice(0, max).map((x) => `${x.label} ${signed(x.gain)}`
    + (withSpan && x.spanMin !== null ? ` (${spanBare(x.spanMin, x.spanMax)}, through ${day(x.to)})` : ''));
  if (inc.length > max) parts.push(`${inc.length - max} more`);
  return parts.join(' · ');
}
/** Spotify's own 7-day figure as a labelled cross-check (never used in the sum), or ''. */
function ownNote(g) {
  const sp = g.services.find((x) => x.platform === 'spotify' && x.own7d !== null);
  return sp ? ` Cross-check only: Spotify’s own 7-day figure for this release is ${n0(sp.own7d)}.` : '';
}
function leftOutText(g) {
  return g.left.map((x) => `${x.label}: ${excludedWords(x.why, x.dataThrough)}`).join('; ');
}
const releasesOf = (disco) => (disco && Array.isArray(disco.releases) ? disco.releases : null);

function relWeekTop(src) {
  const id = 'rel-week-top';
  const rels = releasesOf(src.disco && src.disco.w7);
  if (!rels) return unread(id);
  const rows = rels.map((r) => ({ r, g: gainOf(r) })).filter((x) => x.g).sort((a, b) => b.g.gain - a.g.gain);
  if (!rows.length) return empty(id, 'No release has two stream readings about a week apart on any service yet, so there is no weekly gain to rank.');
  const { r: top, g } = rows[0];
  const out = base(id);
  out.fig = signed(g.gain);
  out.unit = `streams ${g.cover}`.trim();
  out.subject = top.title || 'Untitled release';
  out.win = `${day(g.from)} → ${day(g.to)}${g.span ? ' · ' + g.span : ''} · each service over its own dates`;
  out.sentence = `${out.subject} gained ${signed(g.gain)} streams ${g.cover}${g.span ? ', ' + g.span : ''}: ${breakdownText(g)}.`
    + (!(g.spanMin === 7 && g.spanMax === 7) && g.perWeek !== null ? ` That is about ${n0(g.perWeek)} per 7 days.` : '')
    + (g.left.length ? ` Not counted — ${leftOutText(g)}.` : '')
    + (g.tracks ? ` Counts ${g.tracks}.` : '');
  out.method = 'Each service’s cumulative streams at its newest reading, minus its reading nearest 7 days earlier, each service over its own dates; the combined figure adds those gains. '
    + 'A service with no earlier reading is left out and named, never counted as 0. Spotify’s own 7-day figure is not used in the sum.'
    + ownNote(g);
  out.breakdown = g.included.map((x) => ({ platform: x.platform, label: x.label, gain: x.gain, spanDays: x.spanMin, spanMaxDays: x.spanMax, from: x.from, to: x.to }));
  out.bars = rows.slice(0, 6).map((x) => ({
    label: clip(x.r.title || 'Untitled release', 34),
    sub: breakdownText(x.g, { max: 3, withSpan: false }),
    v: Math.max(0, x.g.gain),
    fig: signed(x.g.gain),
  }));
  return out;
}

function relStillGrowing(src) {
  const id = 'rel-still-growing';
  const w28 = releasesOf(src.disco && src.disco.w28);
  const w56 = releasesOf(src.disco && src.disco.w56);
  if (!w28 || !w56) return unread(id);
  const byId = new Map(w56.map((r) => [String(r.id), r]));
  const rows = [];
  let flagged = 0;
  for (const r of w28) {
    const ga = gainOf(r); const gb = gainOf(byId.get(String(r.id)));
    if (!ga || !gb) continue;
    // Like for like: only a service measured in BOTH windows, and only when its
    // 56-day reading reaches back before its 28-day one.
    const usedKeys = new Set(); let last = 0; let prior = 0; let used = 0; let from = null; let mid = null; let to = null;
    for (const sa of ga.included) {
      const sb = gb.included.find((x) => x.platform === sa.platform);
      if (!sb || !sa.from || !sb.from || !sa.to || !(dayNum(sb.from) < dayNum(sa.from))) continue;
      const p = sb.gain - sa.gain;
      if (p < 0) continue;
      last += sa.gain; prior += p; used += 1; usedKeys.add(sa.platform);
      from = from === null || dayNum(sb.from) < dayNum(from) ? sb.from : from;
      mid = mid === null || dayNum(sa.from) < dayNum(mid) ? sa.from : mid;
      to = to === null || dayNum(sa.to) > dayNum(to) ? sa.to : to;
    }
    if (!used) continue;
    const rel = dayNum(r.releaseDate); const end = dayNum(to);
    if (rel === null || end === null || end - rel < 90) continue;
    // A prior window many times the recent one is usually a first-capture catch-up jump: flagged, not ranked.
    if (prior > 0 && last > 0 && prior > last * 8) { flagged += 1; continue; }
    const dropped = Array.from(new Set(ga.services.concat(gb.services).map((x) => x.platform))).filter((k) => !usedKeys.has(k))
      .map((k) => (ga.services.concat(gb.services).find((x) => x.platform === k) || {}).label || k);
    rows.push({ title: r.title || 'Untitled release', last, prior, used, of: usedKeys.size + dropped.length, dropped, from, mid, to });
  }
  if (!rows.length) return empty(id, 'No release older than 90 days has stream readings reaching back 56 days on any service, so the two 28-day windows cannot be compared yet.');
  const rising = rows.filter((x) => x.last > x.prior);
  rows.sort((x, y) => (y.last - y.prior) - (x.last - x.prior));
  const ref = rows[0];
  const out = base(id);
  out.fig = `${rising.length} of ${rows.length}`;
  out.unit = 'releases gained more in the last 28 days than the 28 before';
  out.win = `${day(ref.from)} → ${day(ref.mid)} vs ${day(ref.mid)} → ${day(ref.to)} · combined across services, each over its own dates`;
  out.sentence = rising.length
    ? `${rising.length} of ${rows.length} releases older than 90 days gained more streams in the last 28 days than in the 28 days before; ${ref.title} leads with ${n0(ref.last)} against ${n0(ref.prior)}, combined ${coverPhrase({ n: ref.used, of: ref.of })}${ref.dropped.length ? ` (${ref.dropped.join(', ')} not measured in both windows, so left out)` : ''}.`
    : `None of the ${rows.length} releases older than 90 days gained more streams in the last 28 days than in the 28 days before.`;
  out.method = 'Combined streams gained over the last ~28 days (each service’s newest reading minus its reading ~28 days earlier) against the ~28 days before that, from the discography read model’s 28- and 56-day windows. '
    + 'Only services measured in both windows are compared, so each release is like for like. Only releases at least 90 days past release. '
    + (flagged ? `${flagged} release${flagged === 1 ? '' : 's'} with an earlier window over 8× the recent one ${flagged === 1 ? 'is' : 'are'} left out as a likely first-capture catch-up. ` : '')
    + 'Spotify’s own figure is not used.';
  out.bars = rows.slice(0, 6).map((x) => ({ label: clip(x.title, 30), sub: `${n0(x.prior)} before · ${coverPhrase({ n: x.used, of: x.of }).replace('across ', '')}`, v: Math.max(0, x.last), fig: `${n0(x.last)} vs ${n0(x.prior)}` }));
  return out;
}

function relShare90(src) {
  const id = 'rel-share-90';
  const rels = releasesOf(src.disco && src.disco.w90);
  if (!rels) return unread(id);
  // A 90-day share only sums the services whose OWN window is about 90 days
  // (>= 60): a service read over a week is not "this quarter", so it is named
  // as not counted instead of being added to a 91-day gain.
  const rows = rels.map((r) => ({ r, g: gainOf(r) }))
    .filter((x) => x.g)
    .map((x) => {
      const matched = x.g.included.filter((s) => s.spanMin !== null && s.spanMin >= 60 && s.lifetime !== null);
      if (!matched.length) return null;
      const short = x.g.included.filter((s) => !matched.includes(s));
      const gain = matched.reduce((n, s) => n + s.gain, 0);
      const cur = matched.reduce((n, s) => n + s.lifetime, 0);
      const g = { ...x.g, gain, included: matched, left: x.g.left.concat(short.map((s) => ({ ...s, why: 'window-mismatch', gain: null }))), cover: coverPhrase({ n: matched.length, of: x.g.services.length }) };
      return { title: x.r.title || 'Untitled release', g, pct: cur > 0 ? (gain / cur) * 100 : null, abs: gain, cur };
    })
    .filter((x) => x && x.g.gain >= 0 && x.pct !== null)
    .sort((a, b) => b.pct - a.pct);
  if (!rows.length) return empty(id, 'No release has a stream reading from about 90 days ago to measure against.');
  const top = rows[0];
  const out = base(id);
  out.fig = pct0(top.pct);
  out.unit = `of ${top.title}’s streams ${top.g.cover}`.trim();
  out.subject = top.title;
  out.win = `${day(top.g.included[0].from)} → ${day(top.g.included[0].to)}${top.g.included.length > 1 ? ' · ' + spanWords(Math.min(...top.g.included.map((x) => x.spanMin)), Math.max(...top.g.included.map((x) => x.spanMax))) : ''} · each service over its own dates`;
  out.sentence = `${pct0(top.pct)} of ${top.title}’s streams (${n0(top.abs)} of ${n0(top.cur)}) ${top.g.cover} came ${top.g.included.length === 1 ? `between ${day(top.g.included[0].from)} and ${day(top.g.included[0].to)}` : 'over each service’s own ~90-day window'}: ${breakdownText(top.g, { withSpan: true })}.`
    + (top.g.left.length ? ` Not counted — ${leftOutText(top.g)}.` : '')
    + (top.g.tracks ? ` Counts ${top.g.tracks}.` : '');
  out.method = 'For each release: streams gained over the last ~90 days, added across the services that have an earlier reading (each over its own dates), divided by those same services’ total at their newest readings. '
    + 'Only services read over about 90 days are added; a service with no earlier reading, or only a shorter window, is left out and named, so the share is of the services shown, not of every service.';
  out.breakdown = top.g.included.map((x) => ({ platform: x.platform, label: x.label, gain: x.gain, spanDays: x.spanMin, spanMaxDays: x.spanMax, from: x.from, to: x.to }));
  out.bars = rows.slice(0, 6).map((x) => ({ label: clip(x.title, 30), sub: `${n0(x.abs)} of ${n0(x.cur)}`, v: x.pct, fig: pct0(x.pct) }));
  return out;
}

// ── Audience ────────────────────────────────────────────────────────────────

function audAccountsMonth(src) {
  const id = 'aud-accounts-month';
  const t = src.trends;
  if (!t || !Array.isArray(t.platforms)) return unread(id);
  const rows = []; let basis = 0; let shrank = 0;
  for (const p of t.platforms) {
    const pts = p && p.followerSeries && Array.isArray(p.followerSeries.points)
      ? p.followerSeries.points.filter((x) => x && num(x.value) !== null && dayNum(x.date) !== null) : [];
    if (pts.length < 2) continue;
    const end = pts[pts.length - 1];
    const cut = dayNum(end.date) - 30;
    const startIdx = pts.map((x) => dayNum(x.date) <= cut).lastIndexOf(true);
    if (startIdx < 0) continue;
    const start = pts[startIdx];
    const srcs = new Set(pts.slice(startIdx).map((x) => x.source).filter((s) => s === 'og_likes' || s === 'exact' || s === 'manual' || s === 'graph'));
    if (srcs.size > 1) { basis += 1; continue; }
    const delta = Number(end.value) - Number(start.value);
    if (delta < 0) shrank += 1;
    const rounded = basePlatform(p.platformKey) === 'youtube'; // YouTube reports rounded subscriber counts
    rows.push({ name: accountName(p.platformKey, p.username), key: p.platformKey, delta, from: start, to: end, rounded, pct: Number(start.value) > 0 ? (delta / Number(start.value)) * 100 : null });
  }
  if (!rows.length) return empty(id, 'No account has follower readings a month apart yet.');
  rows.sort((a, b) => b.delta - a.delta);
  const top = rows[0];
  const out = base(id);
  out.fig = signed(top.delta);
  out.approx = top.rounded;
  out.unit = 'followers';
  out.subject = top.name;
  out.win = `${day(top.from.date)} → ${day(top.to.date)}`;
  out.sentence = `${top.name} grew the most: ${out.approx ? '≈ ' : ''}${signed(top.delta)} followers, from ${n0(top.from.value)} on ${day(top.from.date)} to ${n0(top.to.value)} on ${day(top.to.date)}`
    + (top.pct !== null ? ` (${fmtPct(top.pct, { signed: true })}).` : '.');
  out.method = 'Each account’s newest follower reading minus its reading from about 30 days earlier (the trends read model). Ranked account by account and never added together. '
    + (basis ? `${basis} account${basis === 1 ? '' : 's'} left out because the count’s basis changed inside the window (for example page likes to followers). ` : '')
    + 'YouTube shows rounded subscriber counts, so its figures carry ≈. '
    + (shrank ? `${shrank} account${shrank === 1 ? '' : 's'} shrank.` : '');
  out.bars = rows.filter((r) => r.delta > 0).slice(0, 6).map((r) => ({ label: r.name, sub: '', v: r.delta, fig: (r.rounded ? '≈ ' : '') + signed(r.delta) }));
  return out;
}

function spotifyAudience(src, kind) {
  const a = src.audience;
  const block = a && a[kind];
  if (!block || !Array.isArray(block.platforms)) return null;
  return block.platforms.find((p) => p && p.platformKey === 'spotify') || { windows: [] };
}

function audGeoNew(src) {
  const id = 'aud-geo-new';
  const sp = spotifyAudience(src, 'geo');
  if (!sp) return unread(id);
  const wins = (Array.isArray(sp.windows) ? sp.windows : [])
    .map((w) => ({ at: w.capturedAt, country: (w.scopes || []).find((s) => s && s.scope === 'country') }))
    .filter((w) => w.at && w.country && Array.isArray(w.country.entries) && w.country.entries.length)
    .sort((x, y) => (x.at < y.at ? 1 : -1));
  if (wins.length < 2) return empty(id, 'Spotify country listeners need two captures about four weeks apart; fewer are on record.');
  const now = wins[0];
  const then = wins.find((w) => dayNum(w.at) <= dayNum(now.at) - 28);
  if (!then) return empty(id, 'Spotify country listeners need two captures about four weeks apart; fewer are on record.');
  const key = (e) => String(e.code || e.name || '');
  const old = new Map(then.country.entries.filter((e) => num(e.listeners) !== null).map((e) => [key(e), Number(e.listeners)]));
  const rows = now.country.entries
    .filter((e) => num(e.listeners) !== null && old.has(key(e)))
    .map((e) => ({ name: e.name || e.code || 'Unnamed', delta: Number(e.listeners) - old.get(key(e)), now: Number(e.listeners), then: old.get(key(e)) }))
    .sort((a, b) => b.delta - a.delta);
  const added = now.country.entries.filter((e) => !old.has(key(e))).length;
  if (!rows.length || rows[0].delta <= 0) return empty(id, `No country listed in both Spotify captures (${day(then.at)} and ${day(now.at)}) gained listeners.`);
  const top = rows[0];
  const out = base(id);
  out.fig = signed(top.delta);
  out.unit = `listeners · ${top.name}`;
  out.subject = top.name;
  out.win = `28-day windows to ${day(then.at)} and ${day(now.at)} · Spotify`;
  out.sentence = `${top.name} gained the most: ${n0(top.now)} listeners in the 28 days to ${day(now.at)}, up from ${n0(top.then)} in the 28 days to ${day(then.at)}.`;
  out.method = `Spotify’s listeners-by-country list in two 28-day windows (the audience read model’s captures), compared country by country. These are listeners in each window, not new people. ${then.country.entries.length} countries were listed then and ${now.country.entries.length} now${added ? ` (${added} not listed before)` : ''}. Spotify only.`;
  out.bars = rows.filter((r) => r.delta > 0).slice(0, 6).map((r) => ({ label: r.name, sub: `${n0(r.then)} → ${n0(r.now)}`, v: r.delta, fig: signed(r.delta) }));
  return out;
}

function audNewListeners(src) {
  const id = 'aud-new-listeners';
  const sp = spotifyAudience(src, 'demographics');
  if (!sp) return unread(id);
  const series = (Array.isArray(sp.windows) ? sp.windows : []).map((w) => {
    const dim = (w.dimensions || []).find((d) => d && d.dimension === 'audienceChange');
    const b = dim && Array.isArray(dim.buckets) ? dim.buckets.find((x) => x && x.bucket === 'New listeners') : null;
    return { t: w.capturedAt, v: b ? num(b.listeners) : null };
  }).filter((p) => p.t && p.v !== null).sort((a, b) => (a.t < b.t ? -1 : 1));
  if (!series.length) return empty(id, 'Spotify’s “new listeners” figure has not been captured for this artist.');
  const last = series[series.length - 1];
  const prev = series.length > 1 ? series[series.length - 2] : null;
  const low = series.reduce((m, p) => (p.v < m.v ? p : m), series[0]);
  const out = base(id);
  out.fig = n0(last.v);
  out.unit = 'new Spotify listeners';
  out.win = `28 days to ${day(last.t)}`;
  out.sentence = `Spotify counted ${n0(last.v)} new listeners in the 28 days to ${day(last.t)}`
    + (prev ? ` (${n0(prev.v)} in the capture on ${day(prev.t)}).` : '.');
  out.method = `Spotify for Artists’ own “new listeners” count for the trailing 28 days, as captured (${series.length} capture${series.length === 1 ? '' : 's'}; the lowest was ${n0(low.v)} on ${day(low.t)}). Spotify only.`;
  out.series = series;
  out.bars = series.slice(-8).map((p) => ({ label: day(p.t), sub: '', v: p.v, fig: n0(p.v) }));
  return out;
}

// ── Content ─────────────────────────────────────────────────────────────────

const postsOf = (p) => (p && Array.isArray(p.posts) ? p.posts : null);
const TYPE_NAMES = Object.freeze({ reel: 'Reels', video: 'Videos', short: 'Shorts', image: 'Photos', post: 'Posts', carousel: 'Carousels', photo: 'Photos', live: 'Lives', story: 'Stories' });
const typeName = (t) => TYPE_NAMES[String(t || '').toLowerCase()] || (t ? String(t)[0].toUpperCase() + String(t).slice(1) + 's' : 'Untyped');

function conPostTypes(src) {
  const id = 'con-post-types';
  const posts = postsOf(src.posts180);
  if (!posts) return unread(id);
  const acc = new Map();
  for (const p of posts) {
    const v = num(p.views);
    if (v === null || !p.postType) continue;
    if (basePlatform(p.basePlatform || p.platform) === 'facebook' && v === 0) continue; // unreported, not zero
    const k = String(p.platform);
    if (!acc.has(k)) acc.set(k, { key: k, handle: p.handle, types: new Map() });
    const a = acc.get(k);
    if (!a.types.has(p.postType)) a.types.set(p.postType, []);
    a.types.get(p.postType).push(v);
  }
  const results = [];
  for (const a of acc.values()) {
    const ts = Array.from(a.types.entries()).filter(([, vs]) => vs.length >= 3)
      .map(([t, vs]) => ({ type: t, n: vs.length, med: median(vs) })).sort((x, y) => y.med - x.med);
    if (ts.length < 2) continue;
    results.push({ name: accountName(a.key, a.handle), types: ts, posts: ts.reduce((s, x) => s + x.n, 0) });
  }
  if (!results.length) return empty(id, 'No account has at least two post types with three or more posts reporting views in the last 180 days.');
  results.sort((a, b) => b.posts - a.posts);
  const head = results[0]; const best = head.types[0]; const next = head.types[1];
  const out = base(id);
  out.fig = n0(best.med);
  out.unit = `median views · ${typeName(best.type)}`;
  out.subject = head.name;
  out.win = `Posts from the last 180 days · ${head.name}`;
  out.sentence = `On ${head.name}, ${typeName(best.type).toLowerCase()} do best: a median of ${n0(best.med)} views over ${best.n} posts, against ${n0(next.med)} for ${typeName(next.type).toLowerCase()} (${next.n} posts).`
    + (results.length > 1 ? ` Also: ${results.slice(1, 4).map((r) => `${r.name}, ${typeName(r.types[0].type).toLowerCase()}`).join('; ')}.` : '');
  out.method = 'Median latest views per post type, compared inside one account only (post history read model, posts from the last 180 days). A type needs 3 or more posts with views. Posts that report no views are left out rather than counted as 0; Facebook’s “0 views” means unreported, so those are left out too.';
  out.bars = head.types.slice(0, 6).map((t) => ({ label: typeName(t.type), sub: `${t.n} posts`, v: t.med, fig: n0(t.med) }));
  return out;
}

function conTopComments(src) {
  const id = 'con-top-comments';
  const posts = postsOf(src.posts90);
  if (!posts) return unread(id);
  const best = new Map();
  for (const p of posts) {
    const c = num(p.comments);
    if (c === null) continue;
    const k = String(p.platform);
    const cur = best.get(k);
    if (!cur || c > cur.c) best.set(k, { c, p });
  }
  const rows = Array.from(best.values()).filter((x) => x.c > 0).sort((a, b) => b.c - a.c);
  if (!rows.length) return empty(id, 'No post from the last 90 days reports a comment count.');
  const top = rows[0];
  const out = base(id);
  out.fig = n0(top.c);
  out.unit = 'comments';
  out.subject = `${accountName(top.p.platform, top.p.handle)} · ${day(top.p.publishedAt)}`;
  out.win = 'Posts from the last 90 days';
  out.sentence = `The most-commented post is on ${accountName(top.p.platform, top.p.handle)}: “${clip(top.p.caption || 'Untitled post', 60)}” (${day(top.p.publishedAt)}) with ${n0(top.c)} comments.`;
  out.method = 'Each account’s post with the highest platform-reported comment count at its newest capture (post history read model, posts from the last 90 days). One leader per account; accounts are listed side by side, never added. Uses the platform’s count, not the captured comments (those are capped per post).';
  out.bars = rows.slice(0, 6).map((x) => ({ label: clip(x.p.caption || 'Untitled post', 34), sub: accountName(x.p.platform, x.p.handle), v: x.c, fig: n0(x.c) }));
  return out;
}

function conRegulars(src) {
  const id = 'con-regulars';
  const ci = src.commentsIntel;
  if (!ci || typeof ci !== 'object') return unread(id);
  const reg = ci.regulars;
  if (!reg || !reg.to) return empty(id, 'No captured comments with dates are on record for this artist.');
  const rows = Array.isArray(reg.rows) ? reg.rows : [];
  const count = rows.length + (Number(reg.more) || 0);
  const out = base(id);
  out.fig = n0(count);
  out.unit = `people commented on ${reg.minPosts}+ posts`;
  out.win = `Comments posted ${day(reg.from)} → ${day(reg.to)}`;
  out.sentence = count
    ? `${n0(count)} ${count === 1 ? 'person' : 'people'} commented on ${reg.minPosts} or more posts in the ${reg.days} days to ${day(reg.to)}; the most regular one commented on ${rows[0].posts}.`
    : `No one commented on ${reg.minPosts} or more posts in the ${reg.days} days to ${day(reg.to)}.`;
  out.method = `Captured comments grouped by commenter (the comment-intel read model): a regular commented on ${reg.minPosts} or more different posts in ${reg.days} days. The artist’s own handles are left out. Only comments this Mac captured count, and coverage differs by account. Commenters are shown as Fan A, Fan B…, never by handle.`;
  out.bars = rows.slice(0, 6).map((r, i) => ({ label: FAN(i), sub: (r.platforms || []).map(platformName).filter((v, j, a) => a.indexOf(v) === j).join(' · '), v: Number(r.posts) || 0, fig: `${r.posts} posts` }));
  return out;
}

// ── Pitching ────────────────────────────────────────────────────────────────

function songKey(t) { return String(t || '').replace(/\s+/g, ' ').trim().toLowerCase(); }

function pitSongPlacements(src) {
  const id = 'pit-song-placements';
  const pl = src.playlisting;
  if (!pl || !Array.isArray(pl.submissions)) return unread(id);
  const by = new Map(); let untitled = 0;
  for (const s of pl.submissions) {
    const k = songKey(s.trackTitle);
    if (!k) { untitled += 1; continue; }
    if (!by.has(k)) by.set(k, { title: String(s.trackTitle).replace(/\s+/g, ' ').trim(), pitched: 0, accepted: 0 });
    const r = by.get(k);
    r.pitched += 1;
    if (s.status === 'accepted') r.accepted += 1;
  }
  const rows = Array.from(by.values()).filter((r) => r.accepted > 0).sort((a, b) => (b.accepted - a.accepted) || (b.pitched - a.pitched));
  if (!pl.submissions.length) return empty(id, 'No pitches are on record for this artist.');
  if (!rows.length) return empty(id, 'None of the pitches on record has been accepted yet.');
  const top = rows[0];
  const dd = pl.pitchDedupe || null;
  const out = base(id);
  out.fig = n0(top.accepted);
  out.unit = `accepted · ${top.title}`;
  out.subject = top.title;
  out.win = 'All pitches on record';
  out.sentence = `${top.title} was accepted the most: ${n0(top.accepted)} of its ${n0(top.pitched)} pitches.`;
  out.method = 'Accepted pitches per song, counted from the pitch list after duplicate rows are folded together'
    + (dd && Number.isFinite(dd.uniqueRows) ? ` (${n0(dd.uniqueRows)} pitches from ${n0(dd.rawRows)} rows)` : '')
    + '. Every service’s pitches count toward the song; an accepted pitch is a placement the curator confirmed. '
    + (untitled ? `${untitled} pitch${untitled === 1 ? ' has' : 'es have'} no song title and ${untitled === 1 ? 'is' : 'are'} left out.` : '');
  out.bars = rows.slice(0, 6).map((r) => ({ label: clip(r.title, 32), sub: `of ${n0(r.pitched)} pitched`, v: r.accepted, fig: n0(r.accepted) }));
  return out;
}

const MIN_RESOLVED = 10;

function pitServiceRate(src) {
  const id = 'pit-service-rate';
  const roi = src.pitchRoi;
  const per = roi && roi.funnel && Array.isArray(roi.funnel.perPlatform) ? roi.funnel.perPlatform : null;
  if (!per) return unread(id);
  const rows = per.map((p) => {
    const acc = num(p.accepted) || 0; const rej = num(p.rejected) || 0;
    const resolved = acc + rej;
    return { label: p.label || platformName(p.platformKey), acc, resolved, pending: num(p.pending) || 0, rate: resolved > 0 ? (acc / resolved) * 100 : null };
  }).filter((r) => r.rate !== null);
  const ranked = rows.filter((r) => r.resolved >= MIN_RESOLVED).sort((a, b) => b.rate - a.rate);
  if (!ranked.length) return empty(id, `No pitch service has ${MIN_RESOLVED} or more answered pitches yet, so no rate is reliable enough to rank.`);
  const top = ranked[0];
  const out = base(id);
  out.fig = pct0(top.rate);
  out.unit = `of answered pitches accepted · ${top.label}`;
  out.subject = top.label;
  out.win = 'All pitches on record';
  out.sentence = `${top.label} says yes most often: ${n0(top.acc)} of ${n0(top.resolved)} answered pitches (${pct0(top.rate)}).`;
  out.method = `Per service: accepted ÷ (accepted + declined), from the pitch read model after duplicate rows are folded. Pending pitches are left out of the rate. Services are never pooled. A service needs ${MIN_RESOLVED}+ answered pitches to be ranked`
    + (rows.length > ranked.length ? `; ${rows.length - ranked.length} ${rows.length - ranked.length === 1 ? 'has' : 'have'} fewer and ${rows.length - ranked.length === 1 ? 'is' : 'are'} listed without a rank.` : '.');
  out.bars = ranked.concat(rows.filter((r) => r.resolved < MIN_RESOLVED)).slice(0, 6)
    .map((r) => ({ label: r.label, sub: r.resolved < MIN_RESOLVED ? `only ${r.resolved} answered` : `${r.acc} of ${r.resolved}`, v: r.rate, fig: pct0(r.rate) }));
  return out;
}

function pitWaiting(src) {
  const id = 'pit-waiting';
  const roi = src.pitchRoi;
  const aging = roi && Array.isArray(roi.aging) ? roi.aging : null;
  if (!aging) return unread(id);
  if (!aging.length) return empty(id, 'No pitch is waiting for an answer.');
  const dated = aging.filter((a) => num(a.ageDays) !== null).sort((a, b) => b.ageDays - a.ageDays);
  const undated = aging.length - dated.length;
  if (!dated.length) return empty(id, `${aging.length} pitch${aging.length === 1 ? ' is' : 'es are'} waiting, but none has a pitch date, so how long ${aging.length === 1 ? 'it has' : 'they have'} waited is unknown.`);
  const top = dated[0];
  const title = top.trackTitle || 'Untitled song';
  const out = base(id);
  out.fig = `${n0(top.ageDays)} days`;
  out.unit = `waiting · ${title}`;
  out.subject = `${title} · ${platformName(top.platform)}`;
  out.win = `${aging.length} pending pitch${aging.length === 1 ? '' : 'es'}, as of this read`;
  out.sentence = `${title}’s pitch on ${platformName(top.platform)} has waited longest: ${n0(top.ageDays)} days since ${day(top.datePitched)}.`;
  out.method = 'Pending pitches from the pitch read model, aged from the day each was pitched. '
    + (undated ? `${undated} pending pitch${undated === 1 ? ' has' : 'es have'} no pitch date and ${undated === 1 ? 'is' : 'are'} shown as “date unknown”, never as 0 days.` : '');
  out.bars = dated.slice(0, 6).map((a) => ({ label: clip(a.trackTitle || 'Untitled song', 30), sub: platformName(a.platform), v: Number(a.ageDays), fig: `${n0(a.ageDays)} d` }));
  if (undated) out.bars.push({ label: `${undated} more`, sub: 'date unknown', v: 0, fig: 'date unknown' });
  return out;
}

// ── the catalog ─────────────────────────────────────────────────────────────

/**
 * `needs` names the loaders.js sources a question reads (so the library reads
 * only what its rows need, once, and shares them with the answer sheet).
 */
export const QUESTIONS = Object.freeze([
  Object.freeze({ id: 'rel-week-top', group: 'releases', needs: ['disco'], q: 'Which song gained the most streams over the latest week or so of readings?', shape: relWeekTop }),
  Object.freeze({ id: 'rel-still-growing', group: 'releases', needs: ['disco'], q: 'Which releases are still picking up pace after 90 days?', shape: relStillGrowing }),
  Object.freeze({ id: 'rel-share-90', group: 'releases', needs: ['disco'], q: 'How much of each song’s total streams came in the last 90 days or so?', shape: relShare90 }),
  Object.freeze({ id: 'aud-accounts-month', group: 'audience', needs: ['trends'], q: 'Which accounts grew most this month?', shape: audAccountsMonth }),
  Object.freeze({ id: 'aud-geo-new', group: 'audience', needs: ['audience'], q: 'Where are new Spotify listeners coming from?', shape: audGeoNew }),
  Object.freeze({ id: 'aud-new-listeners', group: 'audience', needs: ['audience'], q: 'How many new Spotify listeners arrived in the last 28 days?', shape: audNewListeners }),
  Object.freeze({ id: 'con-post-types', group: 'content', needs: ['posts180'], q: 'Which post types do best on each platform?', shape: conPostTypes }),
  Object.freeze({ id: 'con-top-comments', group: 'content', needs: ['posts90'], q: 'Which posts drew the most comments?', shape: conTopComments }),
  Object.freeze({ id: 'con-regulars', group: 'content', needs: ['commentsIntel'], q: 'Who comments on my posts again and again?', shape: conRegulars }),
  Object.freeze({ id: 'pit-song-placements', group: 'pitching', needs: ['playlisting'], q: 'Which song got the most playlist placements?', shape: pitSongPlacements }),
  Object.freeze({ id: 'pit-service-rate', group: 'pitching', needs: ['pitchRoi'], q: 'Which pitch service says yes most often?', shape: pitServiceRate }),
  Object.freeze({ id: 'pit-waiting', group: 'pitching', needs: ['pitchRoi'], q: 'Which pitches have waited longest?', shape: pitWaiting }),
]);

/** The four Suggested cards, one per group, in reading order. */
export const SUGGESTED_IDS = Object.freeze(['rel-week-top', 'aud-accounts-month', 'con-top-comments', 'pit-song-placements']);

export function questionById(id) { return QUESTIONS.find((q) => q.id === id) || null; }
export function isQuestion(id) { return !!questionById(id); }

/**
 * answerQuestion(id, src) → the answer, or `undefined` while any source it
 * needs has not been read. Never throws (a shaping error is a failed read).
 */
export function answerQuestion(id, src = {}) {
  const q = questionById(id);
  if (!q) return null;
  for (const k of q.needs) if (src[k] === undefined) return undefined;
  for (const k of q.needs) if (src[k] && src[k].unread === true) return unread(id);
  try { return q.shape(src); } catch (_) { return unread(id); }
}

/** The one-line preview a library row shows (figure first). '' when there is none. */
export function previewText(ans) {
  if (!ans) return '';
  if (ans.status !== 'ok' || ans.fig === null) return ans.status === 'empty' ? 'No data yet' : '';
  return (ans.approx ? '≈ ' : '') + ans.fig + (ans.subject ? ' · ' + ans.subject : '');
}
