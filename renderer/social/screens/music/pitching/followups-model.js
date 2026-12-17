// screens/music/pitching/followups-model.js — the Pitching screen's model
// (DESIGN-1.6 §5.4 "Pitching"; optimize-16 w2b1, unit u25, 2026-09-25).
//
// PURE. No DOM, no IPC, no wall clock unless the caller passes none (`now`
// defaults to the wall clock only in the date helpers of lib/passport-format).
// Input is the pitching adapter's VM (screens/music/pitching/adapter.js):
// rows arrive ONE PER PITCH (D5 read-time dedupe, electron/v2/read-models/
// _pitch-dedupe.js) and each carries `twinIds`. Nothing here re-counts stored
// rows.
//
// ONE DEFINITION of the approval rate, used by every figure on the screen:
//   approval rate = approved ÷ decided, decided = approved + declined.
// Awaiting pitches are left out (an unanswered pitch is not a refusal). It is
// the same rate the pitching funnel (pitch-roi-read-model funnel.acceptRatePct)
// and the report summary print: Elias 71 of 258 = 27.5%, Delia 45 of 109 = 41.3%
// on the clone (tests/opt-w2b1-u25-pitching-model.test.js).
//
// Honesty kept here:
//   · absent is never 0 (a platform that did not report a figure → null);
//   · the platforms' own figures and ours are never merged or summed, and
//     credits of different kinds are never added;
//   · dates are the dates the data has: a pitch date the platform gave, or
//     "date unknown"; an outcome is dated by the capture that noticed it;
//   · an email-like curator handle is never printed (adapter.shownCuratorName).
import { trackKey } from '../../../adapters/title-key.js';
import { canonicalCuratorName, curatorIdentityKey, parsePitchDate, normalizePlaylistUrlKey, playlistIdentityKey } from '../../../adapters/curator-identity.js';
import { fmtDay, fmtPct, fmtCount, daysApart, dayKey, fmtDayOffset } from '../../../lib/passport-format.js';
import { playlistPlatformName } from './compute.js';
import { shownCuratorName, isEmailLikeHandle } from './adapter.js';
import { pitchAgeBand } from '../../../adapters/followups-rule.js';

const PLATFORM_ORDER = ['dailyplaylists', 'submithub', 'groover', 'amazon'];

function _plural(n, one, many) { return n === 1 ? one : (many || one + 's'); }
/**
 * The stable id of a playlist for its followers figure (1.9 Plan D Tasks 11
 * and 12a; WB fix wave): the one playlist key (playlistIdentityKey, which the
 * Playlists matrix groups by too), else `pitch-<id>`. Takes a pitch record row.
 */
export function playlistKeyOf(row = {}) {
  return playlistIdentityKey(row) || `pitch-${row && row.id != null ? row.id : ''}`;
}

/**
 * followersFigure({ key, from, id, at, playlist, platformName }) -> { ref, label, asOf }
 * One playlist's followers figure on any page. The ref names which figure it
 * is: a dated reading (`:followers:snapshot`) or one pitch record's
 * (`:followers:pitch:<id>`), so "already pinned" never matches another number.
 */
export function followersFigure({ key, from = 'pitch', id = null, at = null, playlist = '', platformName = '' } = {}) {
  const dated = from === 'snapshot';
  const what = `${playlist || 'This playlist'} followers on ${platformName}`;
  return {
    ref: `playlist:${key}:followers:${dated ? 'snapshot' : `pitch:${id != null && id !== '' ? id : 'unknown'}`}`,
    label: dated ? `${what}, dated reading` : `${what}, from the pitch record, not dated`,
    asOf: dated ? at : null,
  };
}

function _present(v) { return v != null && v !== '—' && String(v).trim() !== ''; }
function _platformRank(k) { const i = PLATFORM_ORDER.indexOf(k); return i < 0 ? PLATFORM_ORDER.length : i; }

/** The one rate: approved ÷ decided, one decimal; null when nothing is decided. */
export function approvalRate(approved, declined) {
  const a = Number(approved) || 0;
  const d = a + (Number(declined) || 0);
  if (d <= 0) return null;
  return { pct: Math.round((a / d) * 1000) / 10, approved: a, decided: d };
}

/** "27.5% · 71 of 258 decided" — the rate always names its denominator. */
export function rateWords(rate) {
  if (!rate) return null;
  return `${fmtPct(rate.pct)} · ${fmtCount(rate.approved)} of ${fmtCount(rate.decided)} decided`;
}

/** Counts of one set of unique pitches. */
export function tallyRows(rows) {
  const t = { total: 0, accepted: 0, rejected: 0, pending: 0 };
  for (const r of rows || []) {
    t.total++;
    const s = r && r.statusKey;
    if (s === 'accepted') t.accepted++;
    else if (s === 'rejected') t.rejected++;
    else t.pending++;
  }
  t.rate = approvalRate(t.accepted, t.rejected);
  return t;
}

// ── catalog helpers ─────────────────────────────────────────────────────────

/**
 * catalogIndex(releases) → { byKey: Map(trackKey → { title, releaseDate,
 * album, releaseId }), upcoming(now) }. Album tracks carry their album's
 * title; a song released on its own carries none.
 */
export function catalogIndex(releases) {
  const byKey = new Map();
  const list = Array.isArray(releases) ? releases : [];
  for (const r of list) {
    if (!r || !r.title) continue;
    const members = Array.isArray(r.members) ? r.members.filter((m) => m && m.title) : [];
    const isAlbum = members.length > 1;
    if (!isAlbum) {
      const k = trackKey(r.title);
      if (k && !byKey.has(k)) byKey.set(k, { title: r.title, releaseDate: r.releaseDate || null, album: null, releaseId: r.id || null });
    }
    for (const m of members) {
      const k = trackKey(m.title);
      if (!k) continue;
      const prev = byKey.get(k);
      // A single that is also on the album keeps its own (earlier) entry.
      // A title track names no album (the song IS the album's name).
      if (!prev) byKey.set(k, { title: m.title, releaseDate: r.releaseDate || null, album: isAlbum && trackKey(r.title) !== k ? r.title : null, releaseId: m.id || r.id || null });
    }
  }
  return byKey;
}

/** The next release after `now` (earliest release date in the future), or null. */
export function nextRelease(releases, { now = null } = {}) {
  const today = dayKey(now == null ? Date.now() : now);
  let best = null;
  for (const r of Array.isArray(releases) ? releases : []) {
    if (!r || !r.title || !r.releaseDate) continue;
    if (today && r.releaseDate <= today) continue;
    if (!best || r.releaseDate < best.releaseDate) best = r;
  }
  return best ? { title: best.title, releaseDate: best.releaseDate, id: best.id || null, key: trackKey(best.title) } : null;
}

// ── freshness ───────────────────────────────────────────────────────────────

/**
 * freshnessModel(vm) → { platforms: [{ key, name, capturedAt, day }], text }
 * "Statuses can be no newer than your last captures: Daily Playlists Jul 16,
 * SubmitHub Jun 16". Only platforms that hold pitches; a platform never
 * captured says so ("Groover not captured").
 */
export function freshnessModel(vm, { now = null } = {}) {
  const rows = (vm && vm.submissions) || [];
  const truth = (vm && vm.truth) || {};
  const keys = Array.from(new Set(rows.map((r) => r.platformKey).filter(Boolean)))
    .sort((a, b) => _platformRank(a) - _platformRank(b) || a.localeCompare(b));
  const opts = now ? { now } : {};
  const platforms = keys.map((k) => {
    const t = truth[k];
    const at = t && t.capturedAt ? t.capturedAt : null;
    const pending = rows.filter((r) => r.platformKey === k && r.statusKey === 'pending').length;
    return { key: k, name: playlistPlatformName(k), capturedAt: at, day: at ? fmtDay(at, opts) : null, pending };
  });
  if (!platforms.length) return null;
  const parts = platforms.map((p) => (p.day ? `${p.name} ${p.day}` : `${p.name} not captured`));
  return { platforms, text: `Statuses can be no newer than your last captures: ${parts.join(', ')}` };
}

/** "Jul 16 (71 days ago)" — the age always printed, however old (§5.4). */
export function checkedWords(at, { now = null } = {}) {
  if (!at) return null;
  const opts = now ? { now } : {};
  const day = fmtDay(at, opts);
  const n = daysApart(at, now == null ? Date.now() : now, opts);
  if (n == null || n < 0) return day;
  const age = fmtDayOffset(-n);
  return `${day} (${age})`;
}

// ── truth cards ─────────────────────────────────────────────────────────────

function _ourSongCounts(rows) {
  const m = new Map();
  for (const r of rows) {
    const k = r.trackKey || '';
    if (!k) continue;
    let e = m.get(k);
    if (!e) { e = { title: r.track, approved: 0, pending: 0, declined: 0 }; m.set(k, e); }
    if (r.statusKey === 'accepted') e.approved++;
    else if (r.statusKey === 'rejected') e.declined++;
    else e.pending++;
  }
  return m;
}

/**
 * dpReconcile(truth, rows) → the per-song comparison between our records and
 * the dashboard's own song list: { songs: [{ title, ours, dashboard, differs,
 * diffText }], differ: n, ourTotal, ourApproved, dashTotal, dashApproved,
 * songListApproved }. Only songs on either side; nothing is invented.
 */
export function dpReconcile(t, rows) {
  if (!t || !t.dashboard) return null;
  const dpRows = rows.filter((r) => r.platformKey === 'dailyplaylists');
  const ours = _ourSongCounts(dpRows);
  const dash = new Map();
  for (const s of t.songs || []) {
    const k = trackKey(s.track);
    if (k) dash.set(k, s);
  }
  const keys = Array.from(new Set([...ours.keys(), ...dash.keys()]));
  const songs = keys.map((k) => {
    const o = ours.get(k) || { title: null, approved: 0, pending: 0, declined: 0 };
    const d = dash.get(k) || null;
    const title = (d && d.track) || o.title || k;
    const parts = [];
    if (d) {
      for (const [f, word] of [['approved', 'approved'], ['pending', 'awaiting'], ['declined', 'declined']]) {
        if (d[f] == null) continue;
        const diff = o[f] - d[f];
        if (diff !== 0) parts.push(`${diff > 0 ? '+' : '−'}${Math.abs(diff)} ${word}`);
      }
    }
    return {
      title,
      ours: { approved: o.approved, pending: o.pending, declined: o.declined },
      dashboard: d ? { approved: d.approved, pending: d.pending, declined: d.declined } : null,
      differs: !d || parts.length > 0,
      diffText: !d ? 'not on the dashboard’s song list' : (parts.length ? `ours ${parts.join(', ')}` : 'agrees'),
    };
  }).sort((a, b) => (a.differs === b.differs ? a.title.localeCompare(b.title) : (a.differs ? -1 : 1)));
  const dpT = tallyRows(dpRows);
  let songListApproved = null;
  if ((t.songs || []).length && (t.songs || []).every((s) => s.approved != null)) {
    songListApproved = t.songs.reduce((n, s) => n + s.approved, 0);
  }
  return {
    songs,
    differ: songs.filter((s) => s.differs).length,
    ourTotal: dpT.total,
    ourApproved: dpT.accepted,
    dashTotal: t.dashboard.submissions,
    dashApproved: t.dashboard.approved,
    songListApproved,
  };
}

/**
 * truthModel(vm) → [card]. One card per captured pitching platform, in a fixed
 * order: what the platform's own page said at its last capture, beside what
 * our records hold. Platforms with no capture get no card (the freshness row
 * already says "not captured").
 */
export function truthModel(vm, { now = null } = {}) {
  const rows = (vm && vm.submissions) || [];
  const truth = (vm && vm.truth) || {};
  const cards = [];
  const keys = Object.keys(truth).sort((a, b) => _platformRank(a) - _platformRank(b));
  for (const k of keys) {
    const t = truth[k];
    if (!t || !t.capturedAt) continue;
    const mine = tallyRows(rows.filter((r) => r.platformKey === k));
    const base = { key: k, name: t.label || playlistPlatformName(k), capturedAt: t.capturedAt, checked: checkedWords(t.capturedAt, { now }), records: mine };
    if (t.kind === 'dailyplaylists' && t.dashboard) {
      const rec = dpReconcile(t, rows);
      const hist = (t.history || []).filter((h) => h.approved != null);
      let low = null;
      for (const h of hist) if (!low || h.approved < low.approved) low = h;
      cards.push({
        ...base, kind: 'dailyplaylists', source: 'dashboard',
        figures: [
          { key: 'submitted', label: 'submitted', n: t.dashboard.submissions },
          { key: 'approved', label: 'approved', n: t.dashboard.approved },
          { key: 'awaiting', label: 'awaiting', n: t.dashboard.pending },
        ],
        history: hist.length >= 2 ? hist : null,
        low,
        reconcile: rec,
      });
    } else if (t.kind === 'submithub' && t.profile) {
      const p = t.profile;
      cards.push({
        ...base, kind: 'submithub', source: 'profile',
        figures: [
          { key: 'songs', label: _plural(p.songs, 'song'), n: p.songs },
          { key: 'approved', label: 'approved', n: p.approved },
        ],
        approvalPct: p.approvalPct,
        credits: [
          p.spentPremium != null ? { n: p.spentPremium, kind: 'premium' } : null,
          p.spentStandard != null ? { n: p.spentStandard, kind: 'standard' } : null,
        ].filter(Boolean),
      });
    } else if (t.kind === 'groover' && t.band) {
      const b = t.band;
      cards.push({
        ...base, kind: 'groover', source: 'band page',
        figures: [
          { key: 'responses', label: _plural(b.responses, 'response'), n: b.responses },
          { key: 'feedbacks', label: _plural(b.feedbacks, 'feedback', 'feedbacks'), n: b.feedbacks },
          { key: 'shared', label: 'shared', n: b.shared },
        ],
        loaded: b.responses != null && b.responsesLoaded != null ? { loaded: b.responsesLoaded, of: b.responses } : null,
      });
    } else {
      cards.push({ ...base, kind: t.kind || k, source: null, figures: [] });
    }
  }
  return cards;
}

// ── awaiting ────────────────────────────────────────────────────────────────

// SubmitHub's feed stores some pitches with only a relative age ("4 months
// ago"), measured from the capture that read it. It is printed against that
// capture, never turned into a date (§5.4: "about 4 months before Jun 16").
const REL_AGE_RE = /^\s*(?:about\s+)?(a|an|one|\d+)\s+(second|minute|hour|day|week|month|year)s?\s+ago\s*$/i;
const REL_UNIT_DAYS = { second: 0, minute: 0, hour: 0, day: 1, week: 7, month: 30.44, year: 365.25 };

/** parseRelativeAge("4 months ago") → { n: 4, unit: 'month', days: 121.76 } | null. */
export function parseRelativeAge(text) {
  const m = REL_AGE_RE.exec(String(text == null ? '' : text));
  if (!m) return null;
  const n = /^(a|an|one)$/i.test(m[1]) ? 1 : Number(m[1]);
  if (!Number.isFinite(n) || n < 0) return null;
  const unit = m[2].toLowerCase();
  return { n, unit, days: n * REL_UNIT_DAYS[unit] };
}

/**
 * relativeAgeWords("4 months ago", "2026-06-16") → "about 4 months before Jun 16".
 * Without the capture date the age has nothing to count from, and says so.
 */
export function relativeAgeWords(text, capturedAt, { now = null } = {}) {
  const a = parseRelativeAge(text);
  if (!a) return null;
  const amount = a.n === 1 ? (a.unit === 'hour' ? 'an hour' : `a ${a.unit}`) : `${a.n} ${a.unit}s`;
  if (!capturedAt) return `about ${amount} before a capture whose date is not on file`;
  return `about ${amount} before ${fmtDay(capturedAt, now ? { now } : {})}`;
}


function _albumOf(index, row) {
  const e = row.trackKey ? index.get(row.trackKey) : null;
  return e && e.album ? e.album : null;
}

// The age words are THE shared follow-up rule (1.7 D19): main's Friday digest
// reads the same rule from electron/shared/followups.js.
const _ageBand = pitchAgeBand;

/**
 * awaitingModel(vm, { now, releases }) → {
 *   total, byPlatform: [{ key, name, n }], badge,
 *   groups: [{ key, label, dated, checked, rows: [row], hiddenRows: [row],
 *              folds: [{ key, n, text, rows: [row] }], noSong }],
 * }
 * Row = { id, twinIds, song, album, target, curator, followers, pitchedDay,
 *         ageText, platformKey, platformName, remindText }.
 *
 * Dated pitches band by age. Undated pitches group by platform; inside that
 * group (§5.4):
 *   · a pitch with a stored relative age is its own row, "about 4 months
 *     before Jun 16" (counted from the capture that read it);
 *   · pitches with a song but no curator, playlist or date fold into one
 *     line, "7 SubmitHub pitches · curator and date not recorded · Show";
 *   · pitches with nothing but a status fold into "… · song and date not
 *     recorded · Show".
 * A folded line always opens (Show) to its rows: nothing is unreachable.
 */
export function awaitingModel(vm, { now = null, index = null, cap = 4 } = {}) {
  const rows = ((vm && vm.submissions) || []).filter((r) => r.statusKey === 'pending');
  const truth = (vm && vm.truth) || {};
  const idx = index || catalogIndex(vm && vm.releases);
  const opts = now ? { now } : {};
  const today = now == null ? Date.now() : now;
  const byPlatform = [];
  for (const r of rows) {
    let e = byPlatform.find((x) => x.key === r.platformKey);
    if (!e) { e = { key: r.platformKey, name: playlistPlatformName(r.platformKey), n: 0 }; byPlatform.push(e); }
    e.n++;
  }
  byPlatform.sort((a, b) => _platformRank(a.key) - _platformRank(b.key));
  const badge = rows.length
    ? [String(rows.length), ...byPlatform.map((p) => `${p.n} ${p.name}`)].join(' · ')
    : '0';

  const shaped = rows.map((r) => {
    const day = parsePitchDate(r.datePitched);
    const days = day ? daysApart(day, today, opts) : null;
    const curator = shownCuratorName(r.curator === '—' ? '' : r.curator);
    const playlist = _present(r.playlist) ? r.playlist.trim() : '';
    const song = _present(r.track) ? r.track : '';
    const target = playlist || (curator ? curator : '');
    const followers = r.playlistSaves != null && Number.isFinite(Number(r.playlistSaves)) ? Number(r.playlistSaves) : null;
    const t = truth[r.platformKey];
    const age = !day && r.relativeAge ? parseRelativeAge(r.relativeAge) : null;
    const ageText = age ? relativeAgeWords(r.relativeAge, t && t.capturedAt ? t.capturedAt : null, opts) : null;
    return {
      id: r.id, twinIds: r.twinIds || [String(r.id)],
      song, album: song ? _albumOf(idx, r) : null,
      playlist, curator, curatorWithheld: isEmailLikeHandle(r.curator),
      target, followers, pitchedDay: day, days,
      // The followers figure's stable id (1.9 Plan D Task 11): the playlist's
      // link when it has one, else its name on that platform, else the pitch.
      playlistKey: playlistKeyOf(r),
      ageText, ageDays: age ? age.days : null,
      platformKey: r.platformKey, platformName: playlistPlatformName(r.platformKey),
      remindText: _remindText({ song, playlist, curator, platform: playlistPlatformName(r.platformKey), day, ageText }, opts),
    };
  });

  const groups = new Map();
  for (const r of shaped) {
    const t = truth[r.platformKey];
    const checked = t && t.capturedAt ? checkedWords(t.capturedAt, { now }) : null;
    const band = r.pitchedDay ? _ageBand(r.days) : null;
    const key = band ? `d:${band}` : `u:${r.platformKey}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        dated: !!band,
        sortDays: band ? r.days : Infinity,
        label: band || `Pitched: date unknown · ${r.platformName}`,
        checked,
        platformKeys: new Set(),
        rows: [], bare: [], blank: [],
      };
      groups.set(key, g);
    }
    g.platformKeys.add(r.platformKey);
    if (g.checked !== checked) g.checked = g.checked && checked && g.checked !== checked ? null : (g.checked || checked);
    const named = !!(r.playlist || r.curator || r.curatorWithheld);
    if (!g.dated && !r.ageText && !r.song) g.blank.push(r);
    else if (!g.dated && !r.ageText && !named) g.bare.push(r);
    else g.rows.push(r);
  }
  const byAge = (a, b) => (a.days ?? (a.ageDays != null ? 1e6 + a.ageDays : 1e9)) - (b.days ?? (b.ageDays != null ? 1e6 + b.ageDays : 1e9))
    || (a.song || '￿').localeCompare(b.song || '￿');
  const out = Array.from(groups.values())
    .sort((a, b) => (a.dated !== b.dated ? (a.dated ? -1 : 1) : a.sortDays - b.sortDays))
    .map((g) => {
      const list = g.rows.slice().sort(byAge);
      const pn = g.platformKeys.size === 1 ? playlistPlatformName([...g.platformKeys][0]) : '';
      const fold = (fk, list2, what) => ({
        key: `${g.key}:${fk}`, n: list2.length, rows: list2.slice().sort(byAge),
        text: `${list2.length} ${pn} ${_plural(list2.length, 'pitch', 'pitches')} · ${what}`.replace(/\s+/g, ' '),
      });
      const folds = [];
      if (g.bare.length) folds.push(fold('bare', g.bare, 'curator and date not recorded'));
      if (g.blank.length) folds.push(fold('blank', g.blank, 'song and date not recorded'));
      return {
        key: g.key, label: g.label, dated: g.dated,
        checked: g.checked,
        rows: list.slice(0, cap), hiddenRows: list.slice(cap),
        folds,
        // Kept for callers of the first w2b1 shape: the song-less fold, or null.
        noSong: g.blank.length ? { n: g.blank.length, rows: g.blank, text: folds[folds.length - 1].text } : null,
      };
    });
  return { total: rows.length, byPlatform, badge, groups: out };
}

function _remindText({ song, playlist, curator, platform, day, ageText }, opts) {
  const what = song ? `“${song}”` : 'a pitch';
  const to = playlist || curator;
  const when = day ? `, pitched ${fmtDay(day, opts)}` : (ageText ? `, pitched ${ageText}` : '');
  // 1.9 Plan D Task 11 (digest 5 row 9): the playlist or curator name is the
  // owner's own typing (or the platform's), so it is quoted like the song.
  return `Follow up on ${what}${to ? ` to “${to}”` : ''} (${platform}${when})`;
}

// ── pitch next ──────────────────────────────────────────────────────────────

function _playlistIdentity(r) {
  const key = playlistIdentityKey(r);
  if (!key) return null;
  const url = normalizePlaylistUrlKey(r.playlistUrl);
  const name = _present(r.playlist) ? r.playlist.trim().toLowerCase() : '';
  return { url, name, cur: curatorIdentityKey(r.curator), key };
}

/**
 * pitchNextModel(vm, { now, target }) → {
 *   target: { title, releaseDate } | null,
 *   items: [{ key, playlist, curator, platformKey, platformName, approvedSongs,
 *            pitchedSongs, followers, demoted, reason, logDraft }],
 *   pool, firstName,
 * }
 * Playlists that approved at least one of this artist's songs, ranked by how
 * many songs they approved (with the denominator), then followers as the
 * tiebreak. A playlist whose last two answers were declines is demoted below
 * every other. A playlist that already has the target song is left out.
 */
export function pitchNextModel(vm, { now = null, artistName = '', limit = 6, target = undefined } = {}) {
  const rows = (vm && vm.submissions) || [];
  const tgt = target === undefined ? nextRelease(vm && vm.releases, { now }) : target;
  const groups = new Map();
  for (const r of rows) {
    const id = _playlistIdentity(r);
    if (!id) continue;
    let g = groups.get(id.key);
    if (!g) {
      g = { key: id.key, names: new Map(), curators: new Map(), platformKey: r.platformKey, songs: new Map(), followers: null, followersId: null, pitches: [] };
      groups.set(id.key, g);
    }
    const nm = r.playlist.trim();
    g.names.set(nm, (g.names.get(nm) || 0) + 1);
    const cur = shownCuratorName(r.curator === '—' ? '' : r.curator);
    if (cur) g.curators.set(cur, (g.curators.get(cur) || 0) + 1);
    if (r.trackKey) {
      const s = g.songs.get(r.trackKey) || { approved: false, pitched: true };
      if (r.statusKey === 'accepted') s.approved = true;
      g.songs.set(r.trackKey, s);
    }
    const f = r.playlistSaves != null && Number.isFinite(Number(r.playlistSaves)) ? Number(r.playlistSaves) : null;
    if (f != null && (g.followers == null || f > g.followers)) { g.followers = f; g.followersId = r.id != null ? String(r.id) : null; }
    g.pitches.push({ day: parsePitchDate(r.datePitched), status: r.statusKey, id: Number(r.id) || 0 });
  }
  const top = (m) => { let b = ''; let n = -1; for (const [k, v] of m) if (v > n) { b = k; n = v; } return b; };
  const firstName = String(artistName || '').trim().split(/\s+/)[0] || '';
  const items = [];
  for (const g of groups.values()) {
    const approvedSongs = [...g.songs.values()].filter((s) => s.approved).length;
    if (approvedSongs < 1) continue;
    if (tgt && tgt.key && g.songs.has(tgt.key)) continue;
    const pitchedSongs = g.songs.size;
    const decided = g.pitches.filter((p) => p.status === 'accepted' || p.status === 'rejected')
      .sort((a, b) => ((b.day || '') < (a.day || '') ? -1 : (b.day || '') > (a.day || '') ? 1 : b.id - a.id));
    const demoted = decided.length >= 2 && decided[0].status === 'rejected' && decided[1].status === 'rejected';
    const playlist = top(g.names);
    const curator = top(g.curators);
    items.push({
      key: g.key, playlist, curator,
      platformKey: g.platformKey, platformName: playlistPlatformName(g.platformKey),
      approvedSongs, pitchedSongs, followers: g.followers, followersId: g.followersId, demoted,
      reason: `approved ${approvedSongs} of the ${pitchedSongs} ${firstName ? firstName + ' ' : ''}${_plural(pitchedSongs, 'song')} pitched to them`,
      logDraft: { platformKey: g.platformKey, playlistName: playlist, curatorName: curator, trackTitleFree: tgt ? tgt.title : '' },
    });
  }
  items.sort((a, b) => (a.demoted !== b.demoted ? (a.demoted ? 1 : -1)
    : b.approvedSongs - a.approvedSongs
      || (b.approvedSongs / b.pitchedSongs) - (a.approvedSongs / a.pitchedSongs)
      || (b.followers ?? -1) - (a.followers ?? -1)
      || a.playlist.localeCompare(b.playlist)));
  return { target: tgt, items: items.slice(0, limit), pool: items.length, firstName };
}

// ── outcomes ────────────────────────────────────────────────────────────────

/**
 * outcomesModel(events, { now, hidden }) → {
 *   unread, rows: [{ key, kind: 'approved'|'declined'|'awaiting', song, targets: [name],
 *                    curators: [name], noticedDay, eventIds, n }], hiddenRows,
 * }
 * Events are the pitch status changes a capture noticed and nobody has marked
 * seen (pitch_status_events, unacknowledged). Approvals are listed one by
 * one; declines noticed the same day for the same song are grouped.
 * `hidden` holds event ids already marked seen in this window (undo pending).
 */
export function outcomesModel(events, { now = null, hidden = null, cap = 8 } = {}) {
  const hide = hidden instanceof Set ? hidden : new Set(Array.isArray(hidden) ? hidden : []);
  const list = (Array.isArray(events) ? events : []).filter((e) => e && e.id && !hide.has(e.id));
  const opts = now ? { now } : {};
  const rows = [];
  const declines = new Map();
  for (const e of list) {
    const status = String(e.newStatus || '').toLowerCase();
    const kind = status === 'accepted' ? 'approved' : status === 'rejected' ? 'declined' : 'awaiting';
    const song = _present(e.trackTitle) ? String(e.trackTitle).trim() : '';
    const target = _present(e.playlistName) ? String(e.playlistName).trim() : '';
    const curator = shownCuratorName(e.curatorName);
    const day = dayKey(e.occurredAt);
    if (kind === 'declined') {
      const k = `${e.platformKey}|${trackKey(song) || song}|${day}`;
      let g = declines.get(k);
      if (!g) {
        g = { key: `d:${k}`, kind, song, targets: [], curators: [], noticedDay: day, eventIds: [], n: 0, platformKey: e.platformKey, at: e.occurredAt };
        declines.set(k, g);
        rows.push(g);
      }
      g.n++;
      g.eventIds.push(e.id);
      if (target && !g.targets.includes(target)) g.targets.push(target);
      if (curator && !g.curators.includes(curator)) g.curators.push(curator);
      if (String(e.occurredAt) > String(g.at)) g.at = e.occurredAt;
    } else {
      rows.push({
        key: `e:${e.id}`, kind, song, targets: target ? [target] : [], curators: curator ? [curator] : [],
        noticedDay: day, eventIds: [e.id], n: 1, platformKey: e.platformKey, at: e.occurredAt,
      });
    }
  }
  rows.sort((a, b) => (String(b.at) < String(a.at) ? -1 : String(b.at) > String(a.at) ? 1 : (a.kind === 'approved' ? -1 : 1)));
  for (const r of rows) r.noticed = r.noticedDay ? fmtDay(r.noticedDay, opts) : null;
  return { unread: list.length, rows: rows.slice(0, cap), hiddenRows: rows.slice(cap), allIds: list.map((e) => e.id) };
}

// ── performance (collapsed) ─────────────────────────────────────────────────

/** performanceModel(vm) → { rate, platforms: [row], songs: [row], credits: [line], dedupe }. */
export function performanceModel(vm) {
  const rows = (vm && vm.submissions) || [];
  const truth = (vm && vm.truth) || {};
  const all = tallyRows(rows);
  const plat = new Map();
  const song = new Map();
  for (const r of rows) {
    const pk = r.platformKey || '';
    if (!plat.has(pk)) plat.set(pk, []);
    plat.get(pk).push(r);
    const sk = r.trackKey || '';
    if (!sk) continue;
    if (!song.has(sk)) song.set(sk, { title: r.track, rows: [] });
    song.get(sk).rows.push(r);
  }
  const platforms = Array.from(plat.entries())
    .sort((a, b) => _platformRank(a[0]) - _platformRank(b[0]))
    .map(([k, rs]) => ({ key: k, name: playlistPlatformName(k), ...tallyRows(rs) }));
  const songs = Array.from(song.values())
    .map((s) => ({ title: s.title, ...tallyRows(s.rows) }))
    .sort((a, b) => b.total - a.total || a.title.localeCompare(b.title));
  const noSong = rows.filter((r) => !r.trackKey).length;
  const credits = [];
  const sh = truth.submithub && truth.submithub.profile;
  if (sh && (sh.spentPremium != null || sh.spentStandard != null)) {
    credits.push({ platform: 'SubmitHub', parts: [
      sh.spentPremium != null ? `${fmtCount(sh.spentPremium)} premium` : null,
      sh.spentStandard != null ? `${fmtCount(sh.spentStandard)} standard` : null,
    ].filter(Boolean), note: 'SubmitHub’s own total; premium and standard credits are different things, so they are not added' });
  }
  const dd = vm && vm.pitchDedupe;
  return {
    rate: all.rate, total: all.total, pending: all.pending, platforms, songs, noSong, credits,
    dedupe: dd && dd.twinsFolded > 0 ? dd : null,
  };
}

/** The quiet dedupe sentence, or null: "191 duplicate rows from re-captures counted once". */
export function dedupeWords(dd) {
  if (!dd || !(dd.twinsFolded > 0)) return null;
  return `${fmtCount(dd.twinsFolded)} duplicate ${_plural(dd.twinsFolded, 'row')} from re-captures counted once`;
}

/** The artist's own misattribution caution (curator-identity.js), when checked and non-empty. */
export function misattributionModel(vm) {
  const m = vm && vm.misattribution;
  if (!m || m.status !== 'checked' || !Array.isArray(m.groups) || !m.groups.length) return null;
  return m.groups;
}

export { canonicalCuratorName };
