// screens/roster/adapter.js — Roster: the weekly check across artists
// (DESIGN-1.6 §5.10; optimize-16 wave 2b-1, unit 2.10, 2026-09-25).
//
// WHERE THE NUMBERS COME FROM. electron/v2/read-models/workspace-read-model.js
// computes a `roster` block on the existing workspace channel (no new IPC):
// one shared pair of days per metric family (Rule W, cross-artist form, §4.3),
// every follower account's same-source comparison with its passport, Spotify's
// monthly listeners and "streams, last 28 days", the top post of the window
// (§4.6, as of the window end) and the week's posts per platform. This file
// only reads that block and two small side reads, then shapes the view model:
//   - collection:status (every artist) → the writer-health track ("Oldest
//     capture", its 12 weekly ticks, the other overdue sources) and the
//     footer's pitching sentence;
//   - hidden spans (accounts-adapter loadHiddenSpans) → the follower
//     sparklines leave the owner's hidden days undrawn (dropHiddenSpans) and
//     the footer names them (hiddenSpanNote).
// adapters/workspace-adapter.js keeps its own shape (it drops `roster`), so the
// roster block is read from the raw channel here.
//
// Every date and number the view prints is formatted by lib/passport-format.js.
// Sentences that decide what is usual come verbatim from the presentation
// modules (usual-words, timing-context, post-performance) through the block.
// Nothing here adds, averages or totals across accounts, platforms or artists.
import {
  fmtDay, fmtCount, fmtPct, fmtWindow, parseWhen, APPROX, THIN, ARROW,
} from '../../lib/passport-format.js';
import { buildPassport, platformName } from '../../adapters/_shared/passport.js';
import { dropHiddenSpans, hiddenSpanNote, loadHiddenSpans } from '../../adapters/accounts-adapter.js';

const WEEKDAYS = Object.freeze(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
// post-performance typeWord → the word that heads the top-post line (written
// out, never case-mapped at display time: §4.8).
const TYPE_WORDS = Object.freeze({
  reel: 'Reel', photo: 'Photo', video: 'Video', short: 'Short', carousel: 'Carousel', post: 'Post',
  story: 'Story', 'live video': 'Live video', clip: 'Clip', tweet: 'Post',
});

/** The Roster is in the main nav for every role (DESIGN-1.6 §5.1); the seam
 *  stays so a future team-plan permission has one place to land. */
// eslint-disable-next-line no-unused-vars
export function canSeeRoster(profile, org) {
  return true;
}

// ── loaders (window.api only; every one resolves, never rejects) ───────────

/** loadRosterBlock() → { ok, block, error }. The raw workspace read carries `roster`. */
export async function loadRosterBlock() {
  const api = globalThis.window && globalThis.window.api;
  if (!api || !api.v2 || !api.v2.workspace || typeof api.v2.workspace.load !== 'function') {
    return { ok: false, block: null, error: 'unavailable' };
  }
  try {
    // `{ roster: true }` asks main for the Roster block. The v2:workspace:load
    // handler forwards no options yet (then main builds it for a no-argument
    // read); once it does, only this read pays for the block.
    const vm = await api.v2.workspace.load({ roster: true });
    const block = vm && vm.roster && typeof vm.roster === 'object' ? vm.roster : null;
    if (!block) return { ok: false, block: null, error: 'no_roster' };
    if (block.reason === 'error') return { ok: false, block, error: 'read_failed' };
    return { ok: true, block, error: null };
  } catch (_) {
    return { ok: false, block: null, error: 'read_failed' };
  }
}

/** loadRosterHealth() → collection:status for every artist, or null. */
export async function loadRosterHealth() {
  const api = globalThis.window && globalThis.window.api;
  if (!api || !api.collection || typeof api.collection.status !== 'function') return null;
  try {
    const res = await api.collection.status(null);
    return res && !res.error && Array.isArray(res.artists) ? res : null;
  } catch (_) {
    return null;
  }
}

/** loadRosterSpans(artistIds) → { [artistId]: spans[] } (the owner's hidden spans). */
export async function loadRosterSpans(artistIds) {
  const out = {};
  for (const id of Array.isArray(artistIds) ? artistIds : []) {
    try { out[id] = await loadHiddenSpans(id); } catch (_) { out[id] = []; }
  }
  return out;
}

// ── small words ─────────────────────────────────────────────────────────────

function _o(now) { return now ? { now } : {}; }
function _plural(n, one, many) { return `${fmtCount(n)} ${n === 1 ? one : many}`; }
function _weekday(day) {
  const w = parseWhen(day);
  if (!w) return null;
  return WEEKDAYS[new Date(Date.UTC(w.y, w.m - 1, w.d)).getUTCDay()];
}
/** "Mon Sep 14" — the lede's reading days (a comparison, so an arrow joins them). */
export function weekdayDay(day, now = null) {
  const wd = _weekday(day);
  const d = fmtDay(day, _o(now));
  return wd ? `${wd} ${d}` : d;
}
function _handle(row) {
  return row.handleText || platformName(row.platform) || row.platformKey;
}
function _approx(rounded) { return rounded ? APPROX + THIN : ''; }

/** "Up on 4 of 6 accounts this week" — the same-source comparable accounts only. */
export function countSentence(up) {
  if (!up || !up.of) return null;
  return `Up on ${fmtCount(up.up)} of ${_plural(up.of, 'account', 'accounts')} this week`;
}

/** "2 names · 12 accounts" (a single name is not worth saying). */
export function namesLine(names, accounts) {
  const parts = [];
  if (names >= 2) parts.push(_plural(names, 'name', 'names'));
  parts.push(_plural(accounts || 0, 'account', 'accounts'));
  return parts.join(' · ');
}

/** The lede, from the block's shared windows (§5.10). Returns parts so the
 *  view can set the two comparisons in the text weight. */
export function ledeParts(block, artistCount, now = null) {
  const w = block && block.windows ? block.windows : {};
  const f = w.followers;
  const s = w.spotify;
  const parts = [{ t: 'Is each artist growing? ' }];
  if (f && f.ok) {
    parts.push({ t: 'Followers compare ' });
    parts.push({ t: `${weekdayDay(f.from, now)} ${ARROW} ${weekdayDay(f.to, now)}`, strong: true });
    parts.push({ t: artistCount > 1 ? ' for everyone' : '' });
  } else {
    parts.push({ t: 'Followers compare each account’s newest reading with the one a week before' });
  }
  if (s && s.ok) {
    parts.push({ t: '; Spotify compares ' });
    parts.push({ t: `${fmtDay(s.from, _o(now))} ${ARROW} ${fmtDay(s.to, _o(now))}`, strong: true });
    parts.push({ t: ' (Spotify’s dates).' });
  } else {
    parts.push({ t: '.' });
  }
  return parts;
}

/** Column heads, each with ONE basis line (§5.10): the spec's five tracks.
 *  (2026-09-27 W2 integration: "Posts this week" is a line in the Top post
 *  cell and the writer's oldest capture a line in the Artist cell, §5.10
 *  cell 1, so the table fits 1280–1728 with the sidebar open.)
 *  With no block (loading) the heads keep their words and drop only the
 *  dates, so the skeleton has the loaded page's geometry. */
export function columnHeads(block, now = null) {
  const f = block && block.windows ? block.windows.followers : null;
  const artists = block && Array.isArray(block.artists) ? block.artists : [];
  const recorded = !block || artists.some((a) => a.listeners && a.listeners.passport
    && a.listeners.passport.period && a.listeners.passport.period.recorded);
  return [
    { key: 'artist', title: 'Artist', basis: 'accounts up this week' },
    {
      key: 'followers',
      title: 'Followers',
      // 2026-09-27 optimize-16 w2c: the cell draws weekly-change bars by
      // default (the running total one click away), so the basis no longer
      // says "lines".
      basis: ['same source only', f && f.ok ? fmtWindow(f.from, f.to, _o(now)) : null, '12 weeks, own scale']
        .filter(Boolean).join(' · '),
    },
    { key: 'listeners', title: 'Spotify monthly listeners', basis: recorded ? 'unique, last 28 days' : 'unique, rolling window' },
    { key: 'streams', title: 'Spotify streams', basis: 'rolling 28-day total, not new streams' },
    { key: 'post', title: 'Top post this week', basis: 'vs the account’s usual at the same age' },
  ];
}

// ── follower rows ───────────────────────────────────────────────────────────

/** The size flag (§4.5): "Unusual jump: +31.7% in a week (usually under 1%)". */
export function jumpText(jump, rounded = false) {
  if (!jump) return null;
  const pct = jump.pct == null ? null : fmtPct(jump.pct, { signed: true, rounded });
  const span = jump.days === 7 ? 'in a week' : `over ${fmtCount(jump.days)} days`;
  let usual = null;
  if (jump.usualPct != null && Number.isFinite(jump.usualPct)) {
    usual = jump.usualPct < 1 ? 'usually under 1%' : `usually about ${fmtPct(jump.usualPct, { rounded: true }).replace(APPROX + THIN, '')}`;
  }
  const head = pct ? `Unusual jump: ${pct} ${span}` : (jump.headline || 'Unusual jump');
  return usual ? `${head} (${usual})` : head;
}

function _sparkInput(row, spans) {
  const sp = row.spark;
  if (!sp || !Array.isArray(sp.points) || !sp.points.length) return { series: null, window: null, dropped: 0 };
  const { points, dropped } = dropHiddenSpans(sp.points, spans, row.platformKey);
  return {
    series: {
      id: `roster:${row.platformKey}`,
      label: _handle(row),
      noun: row.noun,
      platform: row.platform,
      metricKind: 'level',
      points: points.map((p) => ({
        date: p.date, value: p.value, source: p.source, step: p.step || null, exact: p.step > 0 ? 'rounded' : null,
      })),
    },
    window: { from: sp.from, to: sp.to },
    dropped,
  };
}

function _rowVM(row, artist, spans, now) {
  const p = row.passport;
  const c = p && p.compare ? p.compare : null;
  const out = {
    key: row.platformKey,
    platform: row.platform,
    platformKey: row.platformKey,
    handle: _handle(row),
    persona: row.primary === false && row.persona ? row.persona : null,
    state: row.state,
    passport: p,
    rangeFrom: null,
    switchText: null,
    switchSub: null,
    flag: null,
    flagDoor: null,
    jump: null,
    notRead: null,
    usualText: row.usualText || null,
    spark: _sparkInput(row, spans),
  };
  if (c && c.from && c.to && (row.state === 'change' || row.state === 'same' || row.state === 'unmeasurable')) {
    // "27,951 → 36,802": the view prints the newer value as its passport
    // number (the About card door), so only the older one is text here.
    out.rangeFrom = `${_approx(c.rounded)}${fmtCount(c.from.n)}`;
  }
  if (row.state === 'switch' && row.switch) {
    out.switchText = row.switch.fromNoun
      ? `${row.switch.fromNoun} ${ARROW} ${row.switch.toNoun}`
      : `measure changed ${fmtDay(row.switch.date, _o(now))}`;
    if (p && p.value && p.value.n != null && p.asOf) {
      out.switchSub = `${fmtCount(p.value.n)} on ${fmtDay(p.asOf.dataDate, _o(now))}, the first reading as ${row.noun}`;
    }
  }
  if (row.state === 'not_read' && row.notReadSince) {
    out.notRead = `no reading since ${fmtDay(row.notReadSince, _o(now))}`;
  }
  if (row.jump) {
    out.jump = row.jump;
    out.flag = jumpText(row.jump, !!(c && c.rounded));
    const n = row.jump.postsBetween || 0;
    out.flagDoor = n ? `${_plural(n, 'post', 'posts')} between the readings` : 'no posts between the readings';
  }
  return out;
}

// ── Spotify cells ───────────────────────────────────────────────────────────

function _spotifyVM(cell, now) {
  if (!cell) return { state: 'absent', reason: 'not_collected' };
  if (cell.state === 'error') return { state: 'error' };
  if (cell.state === 'absent') return { state: 'absent', reason: cell.reason || 'not_captured_yet' };
  const p = cell.passport;
  return {
    state: cell.state,
    passport: p,
    asOfText: p && p.asOf && p.asOf.dataDate
      ? `${p.asOf.basis === 'through' ? 'through' : 'as of'} ${fmtDay(p.asOf.dataDate, _o(now))}` : null,
    swingText: cell.swingText || null,
    notRead: cell.state === 'not_read' && cell.notReadSince ? `no reading since ${fmtDay(cell.notReadSince, _o(now))}` : null,
  };
}

// ── top post and posts this week ───────────────────────────────────────────

function _postVM(tp, artist, now) {
  if (!tp) return { state: 'none' };
  if (tp.state === 'error') return { state: 'error' };
  if (tp.state !== 'ok' || !tp.post) return { state: tp.state || 'none', count: tp.count || 0 };
  const x = tp.post;
  const f = x.figure || {};
  const kind = f.metricKey === 'likes' ? 'likes' : 'views';
  const passport = buildPassport({
    kind, platform: x.platformKey || x.platform, value: f.value, dataDate: f.date, artist: artist.name,
    handle: x.handleText, noun: f.noun || kind,
  });
  const pub = x.publishDay ? (x.publishPrecision === 'estimated' ? '~' : '') + fmtDay(x.publishDay, _o(now)) : null;
  const age = f.ageDays == null ? null : (f.ageDays === 0 ? 'so far (posted that day)' : `so far (${_plural(f.ageDays, 'day', 'days')} old)`);
  let timing = null;
  if (x.timing) {
    timing = `Posted between the ${fmtDay(x.timing.from, _o(now))} and ${fmtDay(x.timing.to, _o(now))} readings of ${x.timing.handleText || platformName(x.platform)}, around the same time as the jump above (timing only, ±${fmtCount(x.timing.precisionDays)} days).`;
  }
  return {
    state: 'ok',
    postId: x.postId,
    platform: x.platform,
    typeWord: TYPE_WORDS[String(x.typeWord || '').toLowerCase()] || (x.typeWord ? x.typeWord : 'Post'),
    pubText: pub,
    typeLine: [TYPE_WORDS[String(x.typeWord || '').toLowerCase()] || (x.typeWord ? x.typeWord : 'Post'), pub].filter(Boolean).join(' · '),
    caption: x.caption,
    cover: x.cover,
    passport,
    noun: f.noun || kind,
    metricLabel: f.metricLabel && f.metricLabel !== f.noun ? f.metricLabel : null,
    ageText: age,
    asOfText: f.date ? `as of ${fmtDay(f.date, _o(now))}` : null,
    words: x.words && x.words.display ? x.words.display : null,
    muted: !!(x.words && x.words.badge && x.words.badge.muted),
    reasonText: x.words && x.words.display ? null : x.reasonText,
    timing,
  };
}

function _postsWeekVM(pw, now) {
  if (!pw) return { state: 'none', items: [], windowText: null };
  if (pw.state === 'error') return { state: 'error', items: [] };
  return {
    state: pw.state,
    windowText: pw.from && pw.to ? fmtWindow(pw.from, pw.to, _o(now)) : null,
    items: (pw.perPlatform || []).map((x) => ({ platform: x.platform, name: platformName(x.platform) || x.platform, count: x.count })),
  };
}

// ── health (writer line + pitching sentence) ────────────────────────────────

function _running(c) { return !!c && c.lane !== 'import' && c.grade !== 'stopped'; }
function _isOverdue(c) { return !!c && (c.overdue === true || c.grade === 'missing'); }

/** oldestCapture(connections) → the most overdue collector that is still running. */
export function oldestCapture(connections) {
  let best = null;
  for (const c of Array.isArray(connections) ? connections : []) {
    if (!_running(c)) continue;
    const age = Number(c.ageDays);
    if (!Number.isFinite(age)) continue;
    if (!best || age > best.ageDays) {
      best = {
        key: c.key || null,
        label: c.label || c.platformKey || 'A source',
        ageDays: age,
        day: c.lastCollected ? c.lastCollected.day : null,
        overdue: _isOverdue(c),
        captureDays: Array.isArray(c.captureDays) ? c.captureDays.slice() : null,
      };
    }
  }
  return best;
}

const TICK_WEEKS = 12;

/**
 * captureTicks(captureDays, endDay) → 12 seven-day weeks ending on endDay,
 * oldest first, each { from, to, on }. null when the source keeps no capture
 * days (automatic lanes): an unknown week is never drawn as an empty one.
 */
export function captureTicks(captureDays, endDay) {
  if (!Array.isArray(captureDays) || !captureDays.length) return null;
  const end = parseWhen(endDay);
  if (!end) return null;
  const endN = Date.UTC(end.y, end.m - 1, end.d) / 86400000;
  const iso = (n) => new Date(n * 86400000).toISOString().slice(0, 10);
  const days = new Set(captureDays.map((d) => String(d).slice(0, 10)));
  const out = [];
  for (let w = TICK_WEEKS - 1; w >= 0; w -= 1) {
    const to = endN - (w * 7);
    const from = to - 6;
    let on = false;
    for (let n = from; n <= to && !on; n += 1) on = days.has(iso(n));
    out.push({ from: iso(from), to: iso(to), on });
  }
  return out;
}

/** healthVM(connections, endDay, now) → the writer-health cell. */
export function healthVM(connections, endDay, now = null) {
  const list = Array.isArray(connections) ? connections : [];
  const oldest = oldestCapture(list);
  if (!oldest) return { state: 'none' };
  const ticks = captureTicks(oldest.captureDays, endDay);
  const onWeeks = ticks ? ticks.filter((t) => t.on).length : 0;
  const others = list.filter((c) => _running(c) && _isOverdue(c) && (c.key || c.label) !== (oldest.key || oldest.label)).length;
  return {
    state: 'ok',
    label: oldest.label,
    ageDays: oldest.ageDays,
    ageText: oldest.ageDays === 1 ? 'day' : 'days',
    overdue: oldest.overdue,
    lastText: oldest.day ? `last captured ${fmtDay(oldest.day, _o(now))}` : null,
    ticks,
    ticksLabel: ticks
      ? `${oldest.label}: captured in ${fmtCount(onWeeks)} of the ${TICK_WEEKS} weeks ${fmtWindow(ticks[0].from, ticks[ticks.length - 1].to, _o(now))}`
      : null,
    moreText: others ? `${fmtCount(others)} more overdue in Connections` : 'See all in Connections',
  };
}

function _pitchingDay(connections) {
  let day = null;
  for (const c of Array.isArray(connections) ? connections : []) {
    if (!c || !c.pitching || !c.lastCollected || !c.lastCollected.day) continue;
    if (!day || c.lastCollected.day > day) day = c.lastCollected.day;
  }
  return day;
}

// ── the view model ──────────────────────────────────────────────────────────

/**
 * buildRosterVM(data, { now, artistCount }) → the Roster view model.
 * artistCount (the workspace's artist list) sizes the loading state's
 * Present button before the block arrives.
 * data: { status: 'loading' | 'ready' | 'error', block, health, spans }.
 * state: 'loading' · 'error' · 'empty' (no artists) · 'ready'.
 */
export function buildRosterVM(data, opts = {}) {
  const d = data && typeof data === 'object' ? data : {};
  const block = d.block && typeof d.block === 'object' ? d.block : null;
  const now = (block && block.now) || opts.now || null;
  if (!block) {
    // Loading keeps the loaded page's geometry: the same heads (words, no
    // dates), the Present button sized for the artists the workspace lists.
    const expected = Number.isInteger(opts.artistCount) && opts.artistCount > 0 ? opts.artistCount : 0;
    return {
      state: d.status === 'error' ? 'error' : 'loading',
      error: d.error || null,
      artists: [],
      count: 0,
      expected,
      heads: columnHeads(null, now),
      now,
    };
  }
  if (block.reason === 'error') return { state: 'error', error: 'read_failed', artists: [], count: 0, now };
  const list = Array.isArray(block.artists) ? block.artists : [];
  if (!list.length) return { state: 'empty', artists: [], count: 0, now, reason: block.reason };

  const spansBy = d.spans && typeof d.spans === 'object' ? d.spans : {};
  // The ticks' 12 weeks end on the status read's own day (its "now").
  const healthEnd = (d.health && typeof d.health.now === 'string' && d.health.now) || String(now || '').slice(0, 10) || null;
  const healthBy = new Map(((d.health && d.health.artists) || []).map((a) => [String(a.accountId), a.connections || []]));
  const hiddenNotes = [];
  const pitching = [];

  const artists = list.map((a) => {
    const spans = Array.isArray(spansBy[a.id]) ? spansBy[a.id] : [];
    const conns = healthBy.has(String(a.id)) ? healthBy.get(String(a.id)) : null;
    const rowsAll = (a.followers && Array.isArray(a.followers.rows) ? a.followers.rows : []).map((r) => _rowVM(r, a, spans, now));
    const narrow = new Set(a.followers && a.followers.narrow ? a.followers.narrow : []);
    const wide = new Set(a.followers && a.followers.wide ? a.followers.wide : []);
    // Rows keep the read model's order; each says at which widths it shows.
    const rows = rowsAll.filter((r) => wide.has(r.key) || narrow.has(r.key))
      .map((r) => ({ ...r, tier: narrow.has(r.key) ? 'narrow' : 'wide' }));
    for (const r of rowsAll) {
      if (r.spark.dropped > 0 && (narrow.has(r.key) || wide.has(r.key))) {
        const note = hiddenSpanNote(spans, r.platformKey);
        if (note) hiddenNotes.push(`${a.name} · ${platformName(r.platform)} ${r.handle}: ${note}`);
      }
    }
    if (conns) {
      const pd = _pitchingDay(conns);
      if (pd) pitching.push({ name: a.name, day: pd });
    }
    const fol = a.followers || {};
    return {
      id: a.id,
      name: a.name,
      countSentence: countSentence(a.up),
      namesLine: namesLine(a.names, a.accounts),
      asOfText: a.asOf ? `Numbers as of ${fmtDay(a.asOf, _o(now))}` : null,
      newerText: a.newer ? `Newer readings from ${fmtDay(a.newer, _o(now))} are on ${a.name}’s Today.` : null,
      health: conns ? healthVM(conns, healthEnd, now) : { state: 'unavailable' },
      followers: {
        state: fol.reason === 'error' ? 'error' : (rows.length ? 'ok' : 'none'),
        reason: fol.reason || null,
        rows,
        moreNarrow: Math.max(0, rowsAll.length - narrow.size),
        moreWide: Math.max(0, rowsAll.length - wide.size),
      },
      listeners: _spotifyVM(a.listeners, now),
      streams: _spotifyVM(a.streams, now),
      topPost: _postVM(a.topPost, a, now),
      postsThisWeek: _postsWeekVM(a.postsThisWeek, now),
      errors: a.errors || {},
    };
  });

  // Footer: no totals; pitching absence with its reason; the day basis;
  // Spotify's overlapping windows; the owner's hidden spans.
  const notes = ['Each account is counted on its own: followers, listeners and streams are never added across accounts, platforms or artists.'];
  if (pitching.length) {
    notes.push(`Pitching isn’t on Roster. Its statuses were last captured ${pitching.map((x) => `${fmtDay(x.day, _o(now))} (${x.name})`).join(' and ')}; decisions are on Music › Pitching.`);
  } else {
    notes.push('Pitching isn’t on Roster; decisions are on Music › Pitching.');
  }
  const s = block.windows && block.windows.spotify;
  if (s && s.ok && s.days != null && s.days < 28) {
    notes.push(`Spotify’s two 28-day windows, ending ${fmtDay(s.from, _o(now))} and ${fmtDay(s.to, _o(now))}, share ${fmtCount(28 - s.days)} of their 28 days, so a change between them is small by construction.`);
  }
  notes.push('Days are Central time; a post counts on its Central publish day.');

  return {
    state: 'ready',
    now,
    count: artists.length,
    lede: ledeParts(block, artists.length, now),
    heads: columnHeads(block, now),
    windows: block.windows || {},
    artists,
    notes,
    hiddenNotes,
    quiet: block.reason === 'no_readings',
  };
}

/** The top-post cover URLs the view draws (warmed through media:cover by load()). */
export function coverUrls(vm) {
  return (vm && Array.isArray(vm.artists) ? vm.artists : [])
    .map((a) => a.topPost && a.topPost.cover).filter((u) => typeof u === 'string' && /^https?:\/\//.test(u));
}

// ── the jump card behind a size flag (§4.5) ─────────────────────────────────
//
// The flag's door opens components/jump-card.js under the artist's row. The
// verdict and its sentence are main's (the roster block's `jump`: headline,
// interval, and the ids of the posts published between the two readings,
// filtered by instant there). The posts' words, covers and figures are read
// on demand through the existing v2:postHistory:load channel (a read of the
// local database; no collection request) and matched to those ids; nothing
// here re-decides which posts fall in the interval.

const FOLD_RE = /\s*(?:\.\.\.|…)\s*see more\s*$/i;

/** The scraper's trailing "... See more" is the page's fold, not caption text. */
export function unfoldCaption(text) {
  if (text == null) return null;
  const s = String(text);
  return FOLD_RE.test(s) ? `${s.replace(FOLD_RE, '').trimEnd()}…` : s;
}

/** The smallest Content window that holds the interval's first day (Content's own ids). */
export function contentWindowFor(fromDay, now = null) {
  const f = parseWhen(fromDay);
  if (!f) return '90d';
  const n = parseWhen(now || new Date().toISOString());
  const nowN = n ? Date.UTC(n.y, n.m - 1, n.d) : Date.now();
  const days = Math.round((nowN - Date.UTC(f.y, f.m - 1, f.d)) / 86400000) + 1;
  if (days <= 7) return '7d';
  if (days <= 28) return '28d';
  return '90d';
}

/**
 * loadJumpPosts(artistId, platformKey, fromDay) → { ok, posts }. The account's
 * posts since the interval's base day, newest first (the post index read every
 * screen uses). Resolves, never rejects.
 */
export async function loadJumpPosts(artistId, platformKey, fromDay) {
  const api = globalThis.window && globalThis.window.api;
  const ph = api && api.v2 && api.v2.postHistory;
  if (!ph || typeof ph.load !== 'function' || !artistId || !platformKey) return { ok: false, posts: [] };
  const f = parseWhen(fromDay);
  const since = f ? Date.UTC(f.y, f.m - 1, f.d) : null;
  const rangeDays = since == null ? 90 : Math.min(36500, Math.max(1, Math.ceil((Date.now() - since) / 86400000) + 2));
  try {
    const res = await ph.load(artistId, { platform: platformKey, limit: 100, offset: 0, sort: 'recent', rangeDays });
    if (!res || res.error || !Array.isArray(res.posts)) return { ok: false, posts: [] };
    return { ok: true, posts: res.posts };
  } catch (_) {
    return { ok: false, posts: [] };
  }
}

function _jumpFigure(p) {
  const asOf = p.capturedAt || null;
  if (p.views != null && Number.isFinite(Number(p.views))) return { n: Number(p.views), noun: 'views', asOf };
  if (p.likes != null && Number.isFinite(Number(p.likes))) return { n: Number(p.likes), noun: 'likes', asOf };
  return null;
}

/** The cover the card may draw: only one the media:cover proxy resolved. */
function _resolvedCover(url, mediaCache) {
  if (!url || !mediaCache || typeof mediaCache !== 'object') return null;
  const v = mediaCache[url];
  return typeof v === 'string' && v !== 'pending' && v !== 'error' ? v : null;
}

/** findJumpRow(vm, artistId, key) → { artist, row } for an open jump, or null. */
export function findJumpRow(vm, artistId, key) {
  const a = (vm && Array.isArray(vm.artists) ? vm.artists : []).find((x) => String(x.id) === String(artistId));
  if (!a) return null;
  const row = (a.followers && Array.isArray(a.followers.rows) ? a.followers.rows : []).find((r) => r.key === key && r.jump);
  return row ? { artist: a, row } : null;
}

/**
 * rosterJumpModel(row, loaded, { mediaCache }) → the jump-card model for a
 * roster follower row with a size flag, or null. `loaded` is the post read
 * ({ status: 'loading' | 'ready' | 'error', posts }).
 *   posts    the interval's posts (main's ids, oldest first), with the
 *            post's own caption, type, resolved cover and newest figure;
 *   timing   main's K23 note when the block carries it (`jump.timing`),
 *            else none: the card never words timing itself.
 */
export function rosterJumpModel(row, loaded, { mediaCache = null } = {}) {
  const j = row && row.jump;
  if (!j || !row.passport) return null;
  const ids = new Set((Array.isArray(j.postIds) ? j.postIds : []).map(String));
  const list = loaded && loaded.status === 'ready' && Array.isArray(loaded.posts) ? loaded.posts : [];
  const posts = list.filter((p) => p && p.id != null && ids.has(String(p.id)))
    .sort((x, y) => String(x.publishedAt || '').localeCompare(String(y.publishedAt || '')))
    .map((p) => ({
      id: p.id,
      date: p.publishedAt || null,
      publishedAt: p.publishedAt || null,
      // the post index stores Instagram photos as 'image'; the card's word is "Photo"
      typeWord: p.postType === 'image' ? 'photo' : (p.postType || null),
      caption: p.captionMissing === true ? null : unfoldCaption(p.caption),
      cover: _resolvedCover(p.coverUrl, mediaCache),
      coverUrl: p.coverUrl || null,
      figure: _jumpFigure(p),
    }));
  const t = j.timing && typeof j.timing === 'object' && j.timing.lead ? j.timing : null;
  return {
    passport: row.passport,
    headline: j.headline || jumpText(j, !!(row.passport.compare && row.passport.compare.rounded)),
    shareText: j.shareText || null,
    interval: j.interval ? { from: j.interval.from, to: j.interval.to } : null,
    timing: t ? { lead: t.lead, baseRateText: t.baseRateText || null } : null,
    posts,
    expected: ids.size,
  };
}
