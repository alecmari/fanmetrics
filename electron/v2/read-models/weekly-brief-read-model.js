'use strict';

// D18 corrections seam: daily_snapshots is read RAW here by design — newest reading day (anchor); Apple plays payload (streams, not a corrected column) (allow-list: tests/opt-b5b-corrected-everywhere.test.js).

const { snapshotsFrom, correctedCol } = require('./_effective-snapshots'); // 1.6 B5 corrections seam
// FU-IMPORT F2/F3 (rev 1): a history-import reading is source 'imported' (its own
// family, never the baseline of a capture), has no capture instant (at: null),
// is never "read this week", and a K/M figure from the file carries a rounding
// step (≈). approxSeamSql is read on the snapshotsFrom alias (a corrected cell is exact).
const { IMPORT_PROVENANCE } = require('../import/history/preview');

// weekly-brief-read-model.js — Today's answer-first weekly brief, for ONE
// artist (optimize-16 wave 1c, unit 2.1a, 2026-09-25). DESIGN-1.6 §1.3, §5.2.
//
// loadWeeklyBrief(db, { accountId, now?, lastSeen?, role? }) →
//   { ok, reason, accountId, artist, now, nowBasis, week,
//     masthead, coverage, missing[], whatChanged, cards[], alsoUnusual[],
//     moreUnusual, postedThisWeek, steady{…}, needsYou{…}, ledger[],
//     notesGoals }
//
// THIS FILE DECIDES NOTHING THE PRESENTATION MODULES ALREADY DECIDE. It reads
// the artist's readings and hands them to:
//   presentation/usual.js          Rule W (weeklyComparison), the one "usual",
//                                  judge (unusual / material) and jumpCheck;
//   presentation/usual-words.js    every usual / ladder / change phrase;
//   presentation/timing-context.js posts between the two readings (K23);
//   presentation/post-performance.js  the one post "vs usual" rule;
//   report/outlier-rule.js         OUTLIER_MULTIPLE (a post is unusual at 2×);
//   presentation/collection/collector-status.js  grades, dates, the clock;
//   presentation/collection/capture-queue.js     what to capture next;
//   goals-read-model.js computeGoalProgress       pace.
// It only chooses WHICH series to judge, ranks the unusual ones, folds posts
// into jump cards and writes the templated sentences (§5.2 T1–T6) from the
// fields those modules return.
//
// THE WEEK. "Week ending {newest capture} · {age}": the anchor is the
// artist's newest reading (daily_snapshots data date, or a stream reading's
// day), never the wall clock and never a synthetic start date. The week is the
// 7 days ending on it. A series whose newest reading is older than the week
// was not read this week: it is never a card or a Steady line (its collector's
// chip in Coverage already says so — a fact is said once).
//
// CARDS (§1.3 Q6). Only unusual moves (usual.js judge: all three tests on the
// step-aware lower bound). Ranked by DISTANCE FROM USUAL, one scale for every
// kind: how many times the move clears its own unusual bar —
//   a series: judgement.deviation / max(judgement.threshold, judgement.floor)
//             (the MAD band or the materiality floor, whichever is larger);
//   a post:   ratio / OUTLIER_MULTIPLE (the outlier bar is 2× usual).
// Ties: platform key, then id. Capped at CARD_CAP (4); ranks 5–8 are "Also
// unusual"; the rest are counted (moreUnusual), never dropped silently.
//   Card kinds: audience (a follower / subscriber move; `jump` when
//   jumpCheck.isJump), listener_gauge (a rolling gauge: never "growth", never
//   tinted), streams (a service's plays; the platform's own 7-day figure first
//   when stored — DATA-BLUEPRINT D3), release (one song's plays), post (best
//   upload vs usual on one account).
//   A post card needs a SAME-AGE ratio at or over the outlier bar: an
//   "ages differ" ratio is not evidence enough for its own card. Either kind
//   may FOLD: when a post is named in a same-account audience card's timing
//   note (usual.js/timing-context postsInInterval), it becomes that card's
//   second figure, labelled "around the same time", and frees its slot
//   (§1.3 Q6: the slot goes to the next subject). Folds happen only in cards
//   that finish in the top CARD_CAP of the series ranking, BEFORE the best
//   post is picked; a folded card the best post then pushes below the cap
//   keeps its fold and its row names it. A post is never spent unseen.
//   PLAYS (a service's or a song's) are news only when this week's rate
//   moved (_playsStep); a rate that stepped up before this week and held is
//   "sustained" and named in Steady ("Pantomime", "Middle of Nowhere").
//   Elias Thorne, week ending Sep 21: the Instagram reel of Sep 15 (≈217×, ages
//   differ) folds into the Instagram +8,851 card.
//   POSTS ARE GROUPED INTO CREATIVES exactly as Content groups them (manual
//   override, else normalised caption; creativeKey below) and each creative is
//   summarised by post-performance groupPerformance. §10: a card shows the
//   creative's LEAD upload (the largest single-platform figure) with its own
//   chip; "best: Facebook 485×" is the post page's, never a card's. (When the
//   lead's own ratio does not clear the outlier bar, the card shows the upload
//   that does, so its sentence still carries its evidence.)
//   A CLIP IS SAID ONCE. Folding spends the folded creative AND every upload
//   Content's suggestion row calls the same creative (_same-post-match
//   suggestSameCreatives, the one matcher Content uses): none of them can be
//   the best-post card too. A suggestion is only ever used to leave a clip
//   out; it never groups uploads, adds or names their figures (only the
//   owner's confirmation in Content does that). Elias Thorne, week ending
//   Sep 21: the Voice clip (Instagram 1651 ≈217×, Facebook 1631 485×, TikTok
//   1644, YouTube 1646) is on Today once, folded into the Instagram card.
//   THE BEST-POST CARD is the creative whose `best` (highest same-age ratio)
//   ranks first among this week's posts (see BRIEF_RULES.PRE_WEEK_POST_DAYS):
//   those posted inside the week, then (never ahead of them) one posted in
//   the week before whose first reading only landed this week, marked
//   "posted Sep 13, before this week". Elias Thorne, week ending Sep 21: the
//   Facebook reaction video of Sep 16 (136× usual).
//   The metric is post-performance's LABEL, verbatim (§4.6: "likes (Facebook
//   doesn't report views for photos and text posts)").
//   "Posted this week" lists creatives published inside the week, each headed
//   by its lead upload (the largest figure), other uploads named, not added.
//
// STREAMS AND SONGS. A service's plays are judged as ONE cumulative series
// whose lanes are its songs (usual.js `parts`), so a rounded total is
// step-aware lane by lane (Delia Marsh's YouTube Music "+1,809" holds 9 exact
// plays: not unusual, never a card). Apple Music lifetime plays restate
// (weekly-streams.js appleDropVerdicts), so Apple is judged on its own
// "plays, last 28 days" gauge instead, only where the window is recorded.
//
// NEVER HERE: a cross-platform total, a change across a source switch, a
// causal verb (timing-context lints them), a 0 for a missing reading, a
// hand-typed figure, a "New" mark without a last-seen stamp.
//
// Read-only: every statement is a SELECT on the handle it is given. No IPC
// (unit 1.9 wires `briefing:weekly`). No clock beyond collector-status
// resolveNow (the caller's `now`, else the dataset clock).

const U = require('./presentation/usual');
const W = require('./presentation/usual-words');
const T = require('./presentation/timing-context');
const PP = require('./presentation/post-performance');
const WS = require('./presentation/weekly-streams');
// readingSource: seriesPoints only (1.9 Plan F task 8).
const { legacySourceWord, readingSource } = require('./presentation/reading-source');
const SL = require('./since-last-read-model');
const REG = require('./presentation/platform-registry');
const { normalizeReleaseTitle } = require('../db/helpers/release-title');
const { OUTLIER_MULTIPLE } = require('../report/outlier-rule');
const { suggestSameCreatives } = require('./_same-post-match');
const { STREAMING_CATALOG_BASE_PLATFORMS } = require('./_metric-capability');
const cs = require('./presentation/collection/collector-status');
const cq = require('./presentation/collection/capture-queue');
const { computeGoalProgress } = require('./goals-read-model');
const { parsePitchDate } = require('./_pitch-date');
const { uniquePitchRows, dedupePitchEvents } = require('./_pitch-dedupe');

// ── constants ────────────────────────────────────────────────────────────────

const BRIEF_RULES = Object.freeze({
  WEEK_DAYS: 7,
  CARD_CAP: 4,
  ALSO_CAP: 4,
  CAPTURE_NEXT_CAP: 3,
  MISSING_CAP: 4,
  PINNED_NOTES_CAP: 3,
  LEDGER_FLOOR_FOLLOWERS: 1000,
  RELEASE_NEW_WEEKS: 8,
  EVIDENCE_DAYS: 90,
  SPARK_WEEKS: 12,
  SERIES_LOOKBACK_DAYS: 200,
  PITCH_TITLES: 2,
  POSTED_LIST: 3,
  CAPTION_MAX: 60,
  // WHICH POSTS ARE THIS WEEK'S NEWS (the best-post card; 2026-09-25 verifier
  // round, replacing "any post in its first 14 days"). A post belongs to the
  // brief of the week it was POSTED in. The one exception is a post from the
  // PRE_WEEK_POST_DAYS before the week whose first reading only landed inside
  // this week: no earlier brief could have judged it, so it is judged here,
  // says "posted Sep 13, before this week" and ranks after every one of this
  // week's subjects. A pre-week post already read last week was last week's
  // news (Elias Thorne's Facebook Voice upload: posted and first read Sep 14,
  // so never the best post of the week ending Sep 21). Its figure must still
  // have been read inside the week.
  PRE_WEEK_POST_DAYS: 7,
});

// Social accounts (audience series) in ledger order; YouTube Music's
// subscriber count is display-rounded ("tagged exact" but rounded, DATA-
// BLUEPRINT 1a), YouTube rounds to three significant figures.
const SOCIAL_ORDER = Object.freeze(['instagram', 'tiktok', 'youtube', 'facebook', 'twitch', 'soundcloud', 'youtubemusic']);
const AUDIENCE_ROUNDING = Object.freeze({ youtube: 'sig3', youtubemusic: 'k_display' });
// Rounding inferred, not recorded (the collector writes no tag, or 'exact' on a display-rounded value).
const ROUNDING_INFERRED = Object.freeze({ youtube: true, youtubemusic: true });

// Stream services judged on their per-song lifetime counters.
const STREAM_SERVICES = Object.freeze(['spotify', 'youtubemusic', 'amazon', 'soundcloud', 'pandora']);
const STREAM_ROUNDING = Object.freeze({ youtubemusic: 'k_display' });
// A service's own 7-day figure per song (payload.last7dStreams, stored by
// Spotify and Amazon) is read per row by _streamService / _ownWeek.

const PENDING_BANDS = Object.freeze([
  { key: 'over_90', label: 'Over 90 days', min: 91, max: Infinity },
  { key: '60_90', label: '60–90 days', min: 60, max: 90 },
  { key: '30_60', label: '30–60 days', min: 30, max: 59 },
  { key: 'under_30', label: 'Under 30 days', min: 0, max: 29 },
]);
const DECIDED = new Set(['accepted', 'approved', 'rejected', 'declined']);
const PITCH_SERVICE_NAMES = Object.freeze({ dailyplaylists: 'Daily Playlists', submithub: 'SubmitHub', groover: 'Groover' });
const UNDATED_WHY = Object.freeze({ submithub: "SubmitHub doesn't give a pitch date" });

const MINUS = '−';
const THIN = ' ';
const APPROX = '≈';
const ARROW = '→';

// ── small helpers ────────────────────────────────────────────────────────────

function _all(db, sql, ...params) {
  try { return db.prepare(sql).all(...params); } catch (_) { return []; }
}
// D5 (2026-09-25 optimize-16 w2pre): run the identity-bearing query first; a
// pre-identity schema (no curator/playlist columns) falls back to the plain
// query, whose rows carry no identity and are therefore never folded.
function _allFirst(db, sqls, ...params) {
  for (const sql of sqls) {
    try { return db.prepare(sql).all(...params); } catch (_) { /* try the next shape */ }
  }
  return [];
}
function _get(db, sql, ...params) {
  try { return db.prepare(sql).get(...params) || null; } catch (_) { return null; }
}
function _json(s) {
  try { const v = JSON.parse(s || '{}'); return v && typeof v === 'object' ? v : {}; } catch (_) { return {}; }
}
function _num(v) {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function _group(n) {
  return String(Math.round(Math.abs(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
function fmtCount(n) {
  const v = _num(n);
  if (v == null) return null;
  return (Math.round(v) < 0 ? MINUS : '') + _group(v);
}
function fmtSigned(n) {
  const v = _num(n);
  if (v == null) return null;
  const r = Math.round(v);
  if (r === 0) return '0';
  return (r > 0 ? '+' : MINUS) + _group(r);
}
/**
 * fmtPct(change, base, rounded) → "+31.7%" · "<0.1%" · "≈ +7%" (rounded:
 * whole percent) · null under the small-base rule (base < 100: print only the
 * absolute change). §4.2.
 */
function fmtPct(change, base, rounded) {
  const c = _num(change);
  const b = _num(base);
  if (c == null || b == null || b <= 0 || Math.abs(b) < 100) return null;
  const p = (c / b) * 100;
  if (rounded) {
    const w = Math.round(p);
    if (w === 0) return null;
    return `${APPROX}${THIN}${w > 0 ? '+' : MINUS}${Math.abs(w)}%`;
  }
  if (Math.abs(p) < 0.05) return '<0.1%';
  const r = Math.round(p * 10) / 10;
  return `${r > 0 ? '+' : MINUS}${Math.abs(r).toFixed(1)}%`;
}
function _cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
function _join(items) {
  const xs = items.filter(Boolean);
  if (xs.length <= 1) return xs.join('');
  return `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
}
function _plural(n, one, many) { return `${fmtCount(n)} ${n === 1 ? one : many}`; }
function _clip(text, max) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const chars = Array.from(s);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : s;
}
function _day(v) { return cs.ctDay(typeof v === 'string' ? v : null); }
function _fmtDay(day, ref) { return cs.fmtDay(day, ref); }
/** fmtCompare: "Sep 14 → Sep 21 · 7 days" (§4.2). */
function fmtCompare(from, to, ref) {
  const d = cs.dayDiff(from, to);
  if (d == null) return null;
  return `${_fmtDay(from, ref)} ${ARROW} ${_fmtDay(to, ref)} · ${d === 1 ? '1 day' : `${d} days`}`;
}
function _stripKey(k) { return String(k || '').toLowerCase().replace(/_\d+$/, ''); }
function _platformName(key) { return W.platformName(_stripKey(key)); }

// ── artist, accounts, anchor ─────────────────────────────────────────────────

function _artist(db, accountId) {
  return _get(db, 'SELECT id, name FROM accounts WHERE id = ? AND archived_at IS NULL', accountId);
}

const AT_HANDLES = new Set(['instagram', 'tiktok', 'twitch', 'youtube']);

function _accounts(db, accountId) {
  const personas = new Map(_all(db, 'SELECT id, name, is_primary FROM personas WHERE account_id = ?', accountId)
    .map((p) => [p.id, { name: p.name, primary: !!p.is_primary }]));
  return _all(db, `SELECT platform_key, base_platform, username, persona_id
                     FROM account_platforms WHERE account_id = ? AND enabled = 1
                    ORDER BY platform_key`, accountId).map((r) => {
    const base = _stripKey(r.base_platform || r.platform_key);
    const raw = r.username == null ? null : String(r.username).trim();
    // A URL is not a handle (YouTube Music stores its channel link there).
    const handle = raw && !/[/:]/.test(raw) ? raw : null;
    const persona = personas.get(r.persona_id) || null;
    return {
      platformKey: r.platform_key,
      base,
      handle,
      handleText: handle ? (AT_HANDLES.has(base) ? `@${handle}` : handle) : null,
      persona: persona ? persona.name : null,
      primary: persona ? persona.primary : true,
    };
  });
}

/** The artist's newest reading day: a snapshot's data date or a stream reading's day. */
function _anchor(db, accountId) {
  const snap = _get(db, `SELECT snapshot_date AS d, platform_key AS pk FROM daily_snapshots
                          WHERE account_id = ? ORDER BY snapshot_date DESC, scraped_at DESC LIMIT 1`, accountId);
  const rel = _get(db, `SELECT captured_at AS d, platform_key AS pk FROM release_metric_points
                         WHERE account_id = ? ORDER BY captured_at DESC LIMIT 1`, accountId);
  const cands = [];
  if (snap && snap.d) cands.push({ day: String(snap.d).slice(0, 10), platform: snap.pk });
  if (rel && rel.d) cands.push({ day: _day(String(rel.d)) || String(rel.d).slice(0, 10), platform: rel.pk });
  if (!cands.length) return null;
  cands.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
  return cands[0];
}

// ── series readers (read-only) ───────────────────────────────────────────────

function _since(anchorDay) { return cs.addDays(anchorDay, -BRIEF_RULES.SERIES_LOOKBACK_DAYS); }

// D18: a point whose cell carries a value correction is flagged (only then —
// uncorrected points keep their exact shape).
function _corrFlag(cm, metric) {
  return typeof cm === 'string' && cm.split(',').includes(metric) ? { corrected: true } : {};
}

// Is the reading on `date` in `points` a corrected cell?
function _cellCorrected(points, date) {
  if (!Array.isArray(points) || !date) return false;
  const p = points.find((x) => x && x.date === date);
  return !!(p && p.corrected);
}

// An imported reading: source 'imported', no capture instant, and — when the
// file only knew `metric` as a K/M figure — the display step of that figure.
function _importTag(r, metric) {
  if (!r.imp) return null;
  const rounded = typeof r.ax === 'string' && r.ax.split(',').includes(metric);
  const step = rounded ? Math.max(1, U.stepFor(r.v, 'k_display')) : null;
  return { at: null, source: 'imported', ...(step ? { step } : {}) };
}

function _followerPoints(db, accountId, platformKey, since) {
  return _all(db, `SELECT snapshot_date AS d, scraped_at AS a, followers AS v, followers_source AS s,
                          ${correctedCol(db)} AS cm,
                          ${IMPORT_PROVENANCE.approxSeamSql(db, 'daily_snapshots')} AS ax,
                          ${IMPORT_PROVENANCE.importedSql('daily_snapshots')} AS imp
                     FROM ${snapshotsFrom(db)}
                    WHERE account_id = ? AND platform_key = ? AND snapshot_date >= ?
                    ORDER BY snapshot_date`, accountId, platformKey, since)
    .map((r) => ({ date: r.d, at: r.a, value: r.v, source: r.s, ..._corrFlag(r.cm, 'followers'), ..._importTag(r, 'followers') }));
}

function _monthlyListenerPoints(db, accountId, since) {
  return _all(db, `SELECT snapshot_date AS d, scraped_at AS a, monthly_listeners AS v,
                          ${correctedCol(db)} AS cm,
                          ${IMPORT_PROVENANCE.approxSeamSql(db, 'daily_snapshots')} AS ax,
                          ${IMPORT_PROVENANCE.importedSql('daily_snapshots')} AS imp
                     FROM ${snapshotsFrom(db)}
                    WHERE account_id = ? AND platform_key = 'spotify' AND snapshot_date >= ?
                    ORDER BY snapshot_date`, accountId, since)
    .map((r) => ({ date: r.d, at: r.a, value: r.v, ..._corrFlag(r.cm, 'monthly_listeners'), ..._importTag(r, 'monthly_listeners') }));
}

// Apple "plays, last 28 days": stored under 'apple' in payload.streams, with
// the window recorded in payload.window_label only on some rows (usual.js drops
// the rest for a rolling series).
function _applePlayPoints(db, accountId, since) {
  return _all(db, `SELECT snapshot_date AS d, scraped_at AS a, payload_json AS p
                     FROM daily_snapshots
                    WHERE account_id = ? AND platform_key = 'apple' AND snapshot_date >= ?
                    ORDER BY snapshot_date`, accountId, since)
    .map((r) => {
      const p = _json(r.p);
      return { date: r.d, at: r.a, value: _num(p.streams), window: p.window_label ? String(p.window_label) : null };
    });
}

// One service's per-song lifetime counters → one reading per capture, lanes
// keyed by release id (usual.js `parts`). Also returns per-song series and the
// service's own 7-day figure per capture where stored.
//
// 2026-09-27 optimize-16 W2 integration (u211 outbound parity): every song's
// counter goes through THE one definition (presentation/weekly-streams.js
// normalizeCumulativeStreams) over its FULL history before anything is added,
// so Today, the menu bar, Music and Sheets print the same number for the same
// week. Before, the raw readings were summed and the menu bar held songs at
// a running maximum (Elias Thorne's Amazon: +38 here, +33 in the menu bar for
// Sep 13 → Sep 20; both now read +38). An excluded spike reads its held level.
// A song whose counter RESET (a new basis segment, e.g. Amazon "September"
// 24 → 3 on Sep 7) is REBASED inside the service total: its readings before
// the break are shifted by the break's drop, so the total never counts the
// reset as a loss, every hop keeps its like-for-like gains and the newest
// total is still the sum of the newest readings (Music's lifetime). One song's
// reset therefore never ends the service's measure run. The one place this
// can differ from the menu bar is the single week that CONTAINS a reset
// reading: the definition names that song as a basis change and leaves it
// out, while this total counts its gain after the reset. On the song's own
// series the reset is a measure seam (`method`), never a gain or a loss.
// The series still starts at `since`.
function _streamService(db, accountId, service, since, untilIso) {
  const raw = _all(db, `SELECT m.release_id AS rid, m.platform_key AS platform_key, m.captured_at AS captured_at,
                               m.streams AS streams, m.source AS source, m.payload_json AS payload_json,
                               r.title AS title, r.release_date AS rd
                          FROM release_metric_points m
                          LEFT JOIN releases r ON r.id = m.release_id
                         WHERE m.account_id = ? AND m.platform_key = ?
                           AND (? IS NULL OR substr(m.captured_at, 1, 10) <= ?)
                         ORDER BY m.captured_at`, accountId, service, untilIso || null, untilIso || null);
  // 2026-09-27 optimize-16: readings after the brief's clock are ignored, the
  // same cap sheets-sync _streamLanes applies (menu bar / brief parity).
  // Normalized per release; the rows keep the query's capture order (songs
  // are listed in the order they were first read, as before).
  const byRelease = new Map();
  raw.forEach((r, i) => {
    if (!byRelease.has(r.rid)) byRelease.set(r.rid, []);
    byRelease.get(r.rid).push(i);
  });
  const normAt = new Array(raw.length).fill(null);
  for (const idxs of byRelease.values()) {
    const pts = idxs.map((i) => raw[i]);
    const norm = WS.normalizeCumulativeStreams(pts);
    // Rebase across resets, newest first: `level` = value + the drops of
    // every later break (0 on the newest segment).
    const level = new Array(norm.length).fill(null);
    let offset = 0;
    let after = null; // the next (later) reading: { v, seg }
    for (let k = norm.length - 1; k >= 0; k--) {
      const v = _num(norm[k].streams);
      if (v == null) continue;
      const seg = Number.isInteger(norm[k].basisSeg) ? norm[k].basisSeg : 0;
      if (after && after.seg !== seg) offset += after.v - v;
      level[k] = v + offset;
      after = { v, seg };
    }
    norm.forEach((n, k) => { normAt[idxs[k]] = { ...n, level: level[k] }; });
  }
  const rows = normAt.filter((n) => n && String(n.captured_at) >= String(since));
  const byCap = new Map();
  const songs = new Map();
  for (const r of rows) {
    const c = r.captured_at;
    const date = _day(String(c)) || String(c).slice(0, 10); // 2026-09-27 optimize-16 D13: Central day
    const p = _json(r.payload_json);
    const own = _num(p.last7dStreams != null ? p.last7dStreams
      : (p.signals && p.signals.streamsByWindow ? p.signals.streamsByWindow['7d'] : null));
    if (!byCap.has(c)) byCap.set(c, { date, at: c, source: legacySourceWord(r), parts: {}, own: { sum: 0, n: 0, of: 0 } });
    const cap = byCap.get(c);
    cap.own.of += 1;
    if (own != null) { cap.own.sum += own; cap.own.n += 1; }
    const v = _num(r.streams);
    const seg = Number.isInteger(r.basisSeg) ? r.basisSeg : 0;
    if (v != null && r.level != null) cap.parts[r.rid] = r.level;
    if (!songs.has(r.rid)) songs.set(r.rid, { releaseId: r.rid, title: r.title || null, releaseDate: r.rd || null, points: [] });
    if (v != null) {
      songs.get(r.rid).points.push({ date, at: c, value: v, source: legacySourceWord(r), own, ...(seg ? { method: `basis:${seg}` } : {}) });
    }
  }
  const totals = [];
  for (const cap of byCap.values()) {
    const keys = Object.keys(cap.parts);
    if (!keys.length) continue;
    totals.push({
      date: cap.date, at: cap.at, source: cap.source, parts: cap.parts,
      value: keys.reduce((a, k) => a + cap.parts[k], 0),
      own: cap.own,
    });
  }
  return { service, totals, songs: Array.from(songs.values()) };
}

/**
 * seriesPoints(db, { accountId, key, until }) → { key, kind, points, rounding, window } | null
 * (1.9 Plan F, task 8). One of the brief's own series, built by the same
 * readers the brief uses, for a model that needs the points without the
 * brief: 'audience:<platformKey>' (followers), 'gauge:spotify_ml' (rolling,
 * window '28d' as the brief judges it), 'gauge:apple_plays_28d' (rolling,
 * each point carries its stored window), 'streams:<service>' (cumulative,
 * 'k_display' for youtubemusic). A point whose day is after `until` is
 * dropped, and a stream reading after `until` never enters the per-song
 * normalisation (the reader's own cap). The series starts SERIES_LOOKBACK_DAYS
 * before `until` (all history when no `until`). Unknown key → null. Read-only;
 * loadWeeklyBrief does not call it.
 */
function seriesPoints(db, { accountId, key, until } = {}) {
  if (!db || !accountId || typeof key !== 'string') return null;
  const m = /^(audience|gauge|streams):(.+)$/.exec(key);
  if (!m) return null;
  const untilDay = typeof until === 'string' && /^\d{4}-\d{2}-\d{2}/.test(until) ? until.slice(0, 10) : null;
  const since = untilDay ? cs.addDays(untilDay, -BRIEF_RULES.SERIES_LOOKBACK_DAYS) : '0000-01-01';
  const cut = (pts) => (untilDay ? pts.filter((p) => p && String(p.date).slice(0, 10) <= untilDay) : pts);
  if (m[1] === 'audience') {
    const base = _stripKey(m[2]);
    if (!SOCIAL_ORDER.includes(base) && base !== 'spotify') return null;
    return { key, kind: 'audience', points: cut(_followerPoints(db, accountId, m[2], since)), rounding: AUDIENCE_ROUNDING[base] || null, window: null };
  }
  if (key === 'gauge:spotify_ml') {
    return { key, kind: 'rolling', points: cut(_monthlyListenerPoints(db, accountId, since)), rounding: null, window: '28d' };
  }
  if (key === 'gauge:apple_plays_28d') {
    return { key, kind: 'rolling', points: cut(_applePlayPoints(db, accountId, since)), rounding: null, window: null };
  }
  if (m[1] === 'streams' && STREAM_SERVICES.includes(m[2])) {
    const s = _streamService(db, accountId, m[2], since, untilDay);
    // The brief's totals carry the legacy word (a scrape reads 'api'); the
    // points handed out here carry the reading's true word instead.
    const words = _streamSourceWords(db, accountId, m[2], untilDay);
    const points = cut(s.totals).map((p) => ({ ...p, source: words.has(p.at) ? words.get(p.at) : null }));
    return { key, kind: 'cumulative', points, rounding: STREAM_ROUNDING[m[2]] || null, window: null };
  }
  return null;
}

// One stream capture's source word, read the way source facts read it
// (reading-source readingSource: the 1.8.3 'api' + payload 'scraped' pair is
// 'scrape'; a word it does not know is null). A capture whose rows disagree
// is null: not one recorded source. Keyed by captured_at, as the totals are.
function _streamSourceWords(db, accountId, service, untilDay) {
  const rows = _all(db, `SELECT captured_at, source, payload_json FROM release_metric_points
                          WHERE account_id = ? AND platform_key = ?
                            AND (? IS NULL OR substr(captured_at, 1, 10) <= ?)`,
  accountId, service, untilDay || null, untilDay || null);
  const seen = new Map();
  for (const r of rows) {
    const w = readingSource(r);
    if (!seen.has(r.captured_at)) seen.set(r.captured_at, w);
    else if (seen.get(r.captured_at) !== w) seen.set(r.captured_at, null);
  }
  return seen;
}

// ── cumulative streams (numbers-17 U5b, owner ruling 2026-10-12) ─────────────
// THE headline for streams is CUMULATIVE: each service's newest lifetime
// reading and the gain over ITS OWN window (presentation/weekly-streams.js,
// the one definition), added into one combined figure that always ships with
// its per-service breakdown. Spotify's own 7-day figure is a cross-check only.
const PHANTOM_SUFFIX_RE = /\s+-\s+(Single|EP)$/i;

// The artist's stream lanes: one per release x service, normalized as the
// Music catalog and the Sheets export normalize them (artist-wide Apple drop
// verdicts, running-max clamp, Apple split by basis). Hygiene mirrored from
// sheets-sync _streamLanes so no track is counted twice: an Apple "X - Single"
// or "X - EP" phantom folds into its namesake, and a 'pandora-track:' husk
// with a populated namesake is left out. youtube and youtubemusic stay
// SEPARATE services (registry rule 6); apple and applemusic are one.
function _cumulativeLanes(db, accountId, untilDay) {
  // canonical_key / payload_json are optional (older schemas and the hermetic
  // fixtures lack them): without them no release is grouped or a husk.
  const releases = _allFirst(db, [
    'SELECT id, title, release_date, canonical_key, payload_json FROM releases WHERE account_id = ?',
    'SELECT id, title, release_date FROM releases WHERE account_id = ?',
  ], accountId);
  const all = _all(db, `SELECT m.release_id AS release_id, m.platform_key AS platform_key, m.captured_at AS captured_at,
                               m.streams AS streams, m.source AS source, m.payload_json AS payload_json
                          FROM release_metric_points m
                         WHERE m.account_id = ? AND m.streams IS NOT NULL
                           AND (? IS NULL OR substr(m.captured_at, 1, 10) <= ?)
                         ORDER BY m.captured_at`, accountId, untilDay || null, untilDay || null)
    .filter((r) => REG.isStreamingPlatform(r.platform_key));
  const byRelease = new Map();
  for (const r of releases) byRelease.set(r.id, []);
  for (const p of all) if (byRelease.has(p.release_id)) byRelease.get(p.release_id).push(p);
  const hasData = (id) => (byRelease.get(id) || []).length > 0;
  const isGroupish = (r) => {
    let pj = {};
    try { pj = JSON.parse(r.payload_json || '{}') || {}; } catch (_) { pj = {}; }
    return pj.grouping === 'manual' || (typeof r.canonical_key === 'string' && r.canonical_key.startsWith('group:'));
  };
  const namesakes = new Map();
  for (const r of releases) {
    if (isGroupish(r) || PHANTOM_SUFFIX_RE.test(String(r.title || ''))) continue;
    const norm = normalizeReleaseTitle(r.title);
    if (!norm) continue;
    if (!namesakes.has(norm)) namesakes.set(norm, []);
    namesakes.get(norm).push(r);
  }
  for (const r of releases) {
    const t = String(r.title || '');
    if (!PHANTOM_SUFFIX_RE.test(t) || isGroupish(r)) continue;
    const cands = namesakes.get(normalizeReleaseTitle(t.replace(PHANTOM_SUFFIX_RE, '')));
    if (!cands || !cands.length) continue;
    const base = cands.find((c) => hasData(c.id)) || cands[0];
    const basePts = byRelease.get(base.id) || [];
    const have = new Set(basePts.map((p) => REG.foldStreamingPlatform(p.platform_key)));
    const extra = (byRelease.get(r.id) || []).filter((p) => !have.has(REG.foldStreamingPlatform(p.platform_key)))
      .map((p) => ({ ...p, release_id: base.id }));
    if (extra.length) {
      byRelease.set(base.id, basePts.concat(extra).sort((a, b) => (a.captured_at < b.captured_at ? -1 : a.captured_at > b.captured_at ? 1 : 0)));
    }
    byRelease.delete(r.id);
  }
  const populatedNonHusk = new Set();
  for (const r of releases) {
    if (!byRelease.has(r.id) || !hasData(r.id)) continue;
    if (!(typeof r.canonical_key === 'string' && r.canonical_key.startsWith('pandora-track:'))) {
      populatedNonHusk.add(normalizeReleaseTitle(r.title));
    }
  }
  for (const r of releases) {
    if (typeof r.canonical_key === 'string' && r.canonical_key.startsWith('pandora-track:')
      && populatedNonHusk.has(normalizeReleaseTitle(r.title))) byRelease.delete(r.id);
  }
  // The ONE metric-key fold (registry foldMetricPlatformKeys, shared with the
  // Music catalog, stream-lift and Sheets): a `youtube` lane that ended before
  // the release's `youtubemusic` lane began is the same counter's history and
  // is relabelled, so Elias Thorne's imported YouTube lane (to May 25) is not
  // counted a second time beside the API's YouTube Music lane; concurrent
  // lanes stay two services. Per release, so a handoff on one never folds
  // another's.
  for (const [id, pts] of byRelease.entries()) byRelease.set(id, REG.foldMetricPlatformKeys(pts));
  const kept = [];
  for (const pts of byRelease.values()) kept.push(...pts);
  const verdicts = WS.appleDropVerdicts(kept);
  const lanes = [];
  const lanesByRelease = new Map();
  for (const [id, pts] of byRelease.entries()) {
    if (!pts.length) continue;
    const ls = WS.lanesFromPoints(WS.normalizeCumulativeStreams(pts, { appleVerdicts: verdicts }), id);
    if (!ls.length) continue;
    lanes.push(...ls);
    lanesByRelease.set(id, ls);
  }
  return { lanes, lanesByRelease };
}

function _roundedService(platform) { return REG.isRoundedService(platform); }
function _apx(rounded) { return rounded ? `${APPROX}${THIN}` : ''; }

const NO_GAIN_WORDS = Object.freeze({
  'first-reading': 'No earlier reading to compare yet',
  'too-recent': 'The earlier reading is under 4 days old',
  'basis-changed': 'The counter was restated, so there is no like-for-like gain',
  'unconfirmed-drop': 'The latest reading is an unconfirmed drop',
  'prior-too-old': 'The earlier reading is more than 21 days old',
  'rounded-counts': 'The service rounds its counts, so a weekly change is not measurable',
  'not-read-recently': 'Not read inside the latest window',
});

function _streamsNoun(n) { return Math.abs(Number(n)) === 1 ? 'stream' : 'streams'; }

function _spanWords(p) {
  if (p.spanMinDays == null) return null;
  return p.spanMinDays === p.spanMaxDays
    ? `${p.spanMinDays} ${p.spanMinDays === 1 ? 'day' : 'days'}`
    : `${p.spanMinDays}–${p.spanMaxDays} days`;
}

// One service's cumulative row: HEADLINE = lifetime streams with its
// data-through day; gain over the service's own window beside it.
function _platformBreakdown(p, ref, windowDays) {
  const rounded = _roundedService(p.platform);
  const apx = _apx(rounded);
  // The reason a service has no weekly change, in combineWeekly's order:
  // stale, then no gain, then rounded counts (D14: a service that rounds its
  // counts has no weekly change on any surface; its lifetime still shows).
  // (weekly-streams already gives a rounded service no gain, with reason
  // 'rounded-counts'; the last branch keeps the rule for any other input.)
  const reason = p.stale ? 'not-read-recently'
    : p.gain == null ? (p.noGainReason || 'first-reading')
      : rounded ? 'rounded-counts' : null;
  const inc = reason == null;
  const span = _spanWords(p);
  const gainText = !inc ? null
    : `${fmtSigned(p.gain)} ${_streamsNoun(p.gain)} over ${span}`;
  const perWeekText = inc && p.spanMinDays != null && !(p.spanMinDays === windowDays && p.spanMaxDays === windowDays) && p.perWeek != null
    ? `about ${fmtSigned(p.perWeek)} per ${windowDays} days` : null;
  const partial = p.tracks && p.tracks.measured < p.tracks.total;
  const tracksText = p.tracks && p.tracks.total > 0 && (p.tracks.read < p.tracks.total || partial)
    ? `${p.tracks.measured} of ${p.tracks.total} tracks measured` : null;
  return {
    platform: p.platform,
    label: p.label,
    lifetime: p.lifetime,
    lifetimeText: p.lifetime == null ? null : `${apx}${fmtCount(p.lifetime)}`,
    dataThrough: p.dataThrough,
    dataThroughText: p.dataThrough ? _fmtDay(p.dataThrough, ref) : null,
    gain: inc ? p.gain : null,
    gainText,
    perWeek: inc ? p.perWeek : null,
    perWeekText,
    // An excluded row has one shape whatever its reason (combineWeekly's
    // shared row()): no span and no dates.
    spanDays: inc ? p.spanDays : null,
    spanMinDays: inc ? p.spanMinDays : null,
    spanMaxDays: inc ? p.spanMaxDays : null,
    fromDate: inc ? p.fromDate : null,
    toDate: inc ? p.toDate : null,
    included: inc,
    noGainReason: p.stale || reason === 'rounded-counts' ? reason : p.noGainReason,
    noGainText: inc ? null
      : `${NO_GAIN_WORDS[reason] || NO_GAIN_WORDS['first-reading']}${p.stale && p.dataThrough ? ` (last read ${_fmtDay(p.dataThrough, ref)})` : ''}`,
    tracks: p.tracks,
    tracksText,
    rounded,
  };
}

// Breakdown entries in registry order (the same order everywhere).
function _sortedBreakdown(perPlatform, ref, windowDays) {
  return perPlatform.slice()
    .sort((a, b) => REG.streamingPlatformOrder(a.platform) - REG.streamingPlatformOrder(b.platform) || (a.platform < b.platform ? -1 : 1))
    .map((p) => _platformBreakdown(p, ref, windowDays));
}

// The registry's lifetimeLine / combinedLine already lead with ≈ when any
// included service is a rounded one (YouTube Music) — one rule for every surface.
function _lifetimeWords(lt) { return REG.lifetimeLine(lt); }
function _combinedWords(c) { return REG.combinedLine(c); }

// Spotify's own 7-day figure from the shared definition (each lane's newest
// in-window reading that carries it), shaped like _ownWeek's result.
function _ownFromWeek(spw, ctx) {
  const o = spw && spw.spotifyOwn7d;
  if (!o) return null;
  const of = spw.tracks ? spw.tracks.fresh : o.lanes;
  const partial = o.lanes < of;
  const sample = { n: o.lanes, of, ceiling: null };
  const sampleText = partial ? `${fmtCount(o.lanes)} of ${_plural(of, 'song', 'songs')}` : null;
  const sourceText = `Spotify's own figure${sampleText ? `, ${sampleText}` : ''}`;
  // Songs whose newest own figures fall on different days are summed from
  // each song's own 7 days: say so, and give the real range, never "7 days".
  const spanFrom = cs.addDays(o.fromDay, -6);
  const realDays = o.sameDay ? 7 : (cs.dayDiff(spanFrom, o.day) + 1);
  const text = o.sameDay
    ? `${fmtCount(o.value)} in the 7 days to ${_fmtDay(o.day, ctx.ref)} (${sourceText})`
    : `${fmtCount(o.value)} summed from each song's newest own figure, ${_fmtDay(o.fromDay, ctx.ref)}\u2013${_fmtDay(o.day, ctx.ref)} (${sourceText})`;
  return {
    value: o.value, date: o.day, source: 'platform_own_7d', partial, sample, sampleText, sourceText,
    sameDay: !!o.sameDay, fromDate: o.fromDay, spanDays: realDays,
    text,
    passport: _passport({
      kind: 'streams', noun: 'plays, last 7 days', platform: 'spotify', artist: ctx.artist.name, scope: 'artist',
      n: o.value, display: fmtCount(o.value),
      period: o.sameDay
        ? { kind: 'window', label: 'last 7 days', from: spanFrom, to: o.day, days: 7, recorded: true }
        : { kind: 'window', label: `each song's newest 7 days, ${realDays} days in all`, from: spanFrom, to: o.day, days: realDays, recorded: true },
      asOfBasis: 'through', dataDate: o.day,
      exact: { mark: partial ? 'partial' : null, inferred: false, step: 0, sample: partial ? sample : null, precisionRecorded: true },
    }),
  };
}

function _reasonWords(r) { return NO_GAIN_WORDS[r] || NO_GAIN_WORDS['first-reading']; }

function _streamsPassport(ctx, o) {
  return _passport({
    kind: 'streams', noun: o.noun, platform: o.platform || null, artist: ctx.artist.name, scope: 'artist',
    n: o.n, display: o.display,
    period: o.period,
    asOfBasis: 'through', dataDate: o.dataDate || null,
    exact: { mark: o.rounded ? 'rounded' : null, inferred: false, step: 0, sample: null, precisionRecorded: true },
    absent: o.n == null ? { reason: o.absentReason || 'too_little_history', detail: null } : null,
  });
}

// The ledger's cumulative streams rows: ONE combined row (all services), one
// row per service, in registry order. Combined gain = Σ per-service gains,
// each over its own window; the breakdown always ships with it.
function _cumulativeRows(weekly, ctx) {
  const rows = [];
  if (!weekly || !weekly.perPlatform || !weekly.perPlatform.length) return rows;
  const wd = weekly.windowDays;
  const ref = ctx.ref;
  const c = weekly.combined;
  const lt = weekly.lifetimeTotal;
  const parts = _sortedBreakdown(weekly.perPlatform, ref, wd);
  const anyRounded = !!(lt && lt.platforms.some(_roundedService));
  const gainLine = _combinedWords(c);
  const lifeLine = _lifetimeWords(lt);
  const throughTo = lt ? lt.dataThroughTo : null;
  rows.push({
    key: 'streams_total',
    kind: 'streams_total',
    label: 'Streams, all services',
    platform: null,
    // HEADLINE: how many streams in all, then how many we gained.
    latest: lt ? lt.value : null,
    latestText: lt ? `${_apx(anyRounded)}${fmtCount(lt.value)}` : null,
    lifetime: lt ? {
      value: lt.value, text: lifeLine, services: lt.services, coverage: lt.coverage,
      dataThroughFrom: lt.dataThroughFrom, dataThroughTo: lt.dataThroughTo, tracks: lt.tracks,
      byPlatform: lt.dataThroughByPlatform,
    } : null,
    gain: {
      value: c.gain,
      text: gainLine,
      coverage: c.coverage,
      spanRange: c.spanRange,
      everySpanIsWindow: c.everySpanIsWindow,
      windowDays: wd,
      perWeek: c.perWeek,
      includedPlatforms: c.includedPlatforms,
      excluded: c.excludedPlatforms.map((x) => ({ platform: x.platform, label: x.label, reason: x.reason, reasonText: _reasonWords(x.reason), dataThrough: x.dataThrough })),
      fromDate: c.gain == null ? null : c.fromDate,
      toDate: c.gain == null ? null : c.toDate,
      datesText: c.gain == null || !c.fromDate || !c.toDate ? null : `${_fmtDay(c.fromDate, ref)} ${ARROW} ${_fmtDay(c.toDate, ref)}`,
      noGainText: c.gain == null ? 'No service has an earlier reading to compare yet' : null,
    },
    vsText: gainLine || 'No service has an earlier reading to compare yet',
    breakdown: parts,
    asOf: throughTo,
    asOfText: throughTo ? _fmtDay(throughTo, ref) : null,
    passport: _streamsPassport(ctx, {
      noun: 'streams, all services', n: lt ? lt.value : null, display: lt ? `${_apx(anyRounded)}${fmtCount(lt.value)}` : null,
      period: { kind: 'point', label: null, from: null, to: null, days: null, recorded: true },
      dataDate: throughTo, rounded: anyRounded, absentReason: 'not_captured_yet',
    }),
  });
  for (const part of parts) {
    const p = weekly.perPlatform.find((x) => x.platform === part.platform);
    rows.push({
      key: `cumulative:${part.platform}`,
      kind: 'streams_platform',
      label: `${part.label} streams`,
      platform: part.platform,
      latest: part.lifetime,
      latestText: part.lifetimeText,
      asOf: part.dataThrough,
      asOfText: part.dataThroughText,
      lifetime: { value: part.lifetime, text: part.lifetimeText, dataThrough: part.dataThrough, lifetimeFrom: p.lifetimeFrom },
      gain: { value: part.gain, text: part.gainText, perWeek: part.perWeek, perWeekText: part.perWeekText,
        spanDays: part.spanDays, spanMinDays: part.spanMinDays, spanMaxDays: part.spanMaxDays,
        fromDate: part.fromDate, toDate: part.toDate, noGainReason: part.noGainReason, noGainText: part.noGainText },
      vsText: part.gainText ? `${part.gainText}${part.perWeekText ? `, ${part.perWeekText}` : ''}` : part.noGainText,
      tracksText: part.tracksText,
      rounded: part.rounded,
      passport: _streamsPassport(ctx, {
        noun: 'streams', platform: _stripKey(part.platform), n: part.lifetime, display: part.lifetimeText,
        period: { kind: 'point', label: null, from: null, to: null, days: null, recorded: true },
        dataDate: part.dataThrough, rounded: part.rounded, absentReason: 'not_captured_yet',
      }),
    });
  }
  return rows;
}

// A release's cumulative row (first 8 weeks): all-services combined gain and
// lifetime, per-service breakdown; Spotify's own 7-day figure rides along as a
// named cross-check only.
function _releaseCumulativeRow(song, ctx) {
  const lanes = ctx.cum.lanesByRelease.get(song.releaseId) || [];
  const w = WS.weeklyStreamsChange(lanes, { windowDays: 7, endDay: ctx.anchor.day, owners: [song.releaseId] });
  const c = w.combined;
  const lt = w.lifetimeTotal;
  const throughTo = lt ? lt.dataThroughTo : null;
  const sp = WS.platformWeek(w, 'spotify');
  const own = sp && sp.spotifyOwn7d ? sp.spotifyOwn7d : null;
  const gainLine = _combinedWords(c);
  const hasGain = c.gain != null;
  const anyRounded = !!(lt && lt.platforms.some(_roundedService));
  const lifeLine = lt ? _lifetimeWords(lt) : null;
  const noGainText = 'No service has an earlier reading to compare yet';
  // No gain yet: fall back to the release's lifetime streams (said as such),
  // with the reason beside it; never an empty row.
  const showLife = !hasGain && !!lt;
  return {
    key: `release:${song.releaseId}`,
    label: `"${song.title || 'A release'}" · ${showLife ? 'streams so far, all services' : 'streams gained, all services'}`,
    platform: null, kind: 'release', releaseId: song.releaseId, latestKind: hasGain ? 'gain' : (showLife ? 'lifetime' : 'gain'),
    latest: hasGain ? c.gain : (showLife ? lt.value : null),
    latestText: hasGain ? gainLine : (showLife ? `${_apx(anyRounded)}${fmtCount(lt.value)}` : null),
    vsText: hasGain ? null : noGainText,
    lifetime: lt ? { value: lt.value, text: lifeLine, services: lt.services, coverage: lt.coverage, dataThroughTo: lt.dataThroughTo } : null,
    gain: { value: c.gain, text: gainLine, coverage: c.coverage, spanRange: c.spanRange, everySpanIsWindow: c.everySpanIsWindow,
      fromDate: hasGain ? c.fromDate : null, toDate: hasGain ? c.toDate : null,
      datesText: hasGain && c.fromDate && c.toDate ? `${_fmtDay(c.fromDate, ctx.ref)} ${ARROW} ${_fmtDay(c.toDate, ctx.ref)}` : null,
      noGainText: hasGain ? null : noGainText },
    breakdown: _sortedBreakdown(w.perPlatform, ctx.ref, w.windowDays),
    spotifyOwn7d: own ? { value: own.value, day: own.day, label: own.label, text: `${own.label}: ${fmtCount(own.value)}, through ${_fmtDay(own.day, ctx.ref)}` } : null,
    asOf: throughTo,
    asOfText: throughTo ? _fmtDay(throughTo, ctx.ref) : null,
    passport: _streamsPassport(ctx, {
      noun: showLife ? 'streams so far, all services' : 'streams gained, all services',
      n: hasGain ? c.gain : (showLife ? lt.value : null),
      display: hasGain ? gainLine : (showLife ? `${_apx(anyRounded)}${fmtCount(lt.value)}` : null),
      period: hasGain
        ? { kind: 'window', label: `over ${_spanWords({ spanMinDays: c.spanRange.min, spanMaxDays: c.spanRange.max })}`, from: c.fromDate, to: c.toDate, days: c.spanRange.max, recorded: true }
        : { kind: 'point', label: null, from: null, to: null, days: null, recorded: true },
      dataDate: throughTo, rounded: anyRounded, absentReason: 'too_little_history',
    }),
  };
}

function _posts(db, accountId) {
  const rows = _all(db, `SELECT id, platform_key, base_platform, post_type, caption, url, published_at
                           FROM posts WHERE account_id = ? AND deleted_at IS NULL`, accountId);
  // title / description are optional columns (older schemas and the hermetic
  // fixtures lack them): read them separately so a missing column never
  // empties the post list.
  const extra = new Map(_all(db, `SELECT id, title, description FROM posts WHERE account_id = ? AND deleted_at IS NULL`, accountId)
    .map((r) => [Number(r.id), r]));
  // The owner's live grouping corrections (migration 055); absent table → none.
  const groups = new Map(_all(db, `SELECT post_id, group_id FROM post_group_overrides
                                    WHERE account_id = ? AND undone_at IS NULL`, accountId)
    .map((r) => [Number(r.post_id), r.group_id]));
  return rows.map((r) => {
    const x = extra.get(Number(r.id)) || {};
    const p = { ...r, title: x.title == null ? null : x.title, description: x.description == null ? null : x.description, group_id: groups.get(Number(r.id)) || null };
    p.creativeKey = creativeKey(p);
    return p;
  });
}

// ── the creative (one post across platforms) ─────────────────────────────────
// MIRROR of renderer/social/screens/content/posts.js normCaption() and
// creativeKey() (D-U31-2), so Today groups uploads exactly as Content's cards
// do: a live manual override (post_group_overrides) first, then no caption on
// record (its own creative), then the normalised caption. The renderer module
// is ESM and imports DOM helpers, so it cannot be required here; the parity
// test (tests/opt-w1c-u21a-weekly-brief-fix.test.js) evaluates the renderer's
// own two functions against these on every clone post. Same-creative
// SUGGESTIONS (_same-post-match.js) never GROUP here: only the owner's
// confirmation makes a group (the Voice clip's four tailored captions stay four
// creatives until the owner confirms them). They are used for one thing only,
// _suggestedSame below: a clip folded into a card is not said again.
function normCaption(s) {
  return String(s == null ? '' : s)
    .toLowerCase()
    .replace(/#[\w]+/g, ' ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function _blank(v) { return v == null || String(v).trim() === ''; }
function creativeKey(p) {
  const gid = p.group_id != null ? p.group_id : p.groupId;
  if (typeof gid === 'string' && gid) return `g:${gid}`;
  const missing = _blank(p.caption) && _blank(p.title) && _blank(p.description);
  const norm = missing ? '' : normCaption(p.caption || p.title || p.description);
  return norm ? `c:${norm}` : `p:${p.id}`;
}

// Uploads grouped into creatives (insertion order kept), each summarised by
// post-performance groupPerformance (lead = the largest figure, best = the
// highest same-age ratio; never an added figure).
function _creatives(results, postById) {
  const byKey = new Map();
  for (const r of results) {
    const p = postById.get(Number(r.postId));
    const key = p && p.creativeKey ? p.creativeKey : `p:${r.postId}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(r);
  }
  return Array.from(byKey.entries()).map(([key, list]) => ({ key, results: list, group: PP.groupPerformance(list) }));
}

// Content's suggestion row, exactly as post-history-read-model
// loadCreativeSuggestions computes it: the artist's live social uploads (no
// streaming-catalog rows) that carry no live manual override, through the one
// shared matcher. → Map(postId → suggestionId). Identity only (see the header).
function _suggestedSame(posts) {
  const free = posts.filter((p) => p.group_id == null
    && !STREAMING_CATALOG_BASE_PLATFORMS.has(String(p.base_platform || '').toLowerCase()));
  const out = new Map();
  let groups = [];
  try { groups = suggestSameCreatives(free); } catch (_) { groups = []; }
  for (const g of groups) for (const id of g.postIds) out.set(Number(id), g.suggestionId);
  return out;
}

// The first day each upload was read (a point carrying views or likes), as a
// Central day. → Map(postId → 'YYYY-MM-DD').
function _firstReads(db, accountId) {
  return new Map(_all(db, `SELECT post_id AS id, MIN(captured_at) AS f FROM post_metric_points
                            WHERE account_id = ? AND (views IS NOT NULL OR likes IS NOT NULL)
                            GROUP BY post_id`, accountId)
    .map((r) => [Number(r.id), _day(String(r.f))]));
}

// A post figure strong enough to stand as evidence of an unusual post: a
// ratio at or over the outlier bar, on a same-age or ages-differ baseline.
function _clearsBar(r) {
  return !!r && r.basis !== PP.BASIS.NONE && r.ratio != null && r.ratio >= OUTLIER_MULTIPLE;
}

// Rank order: distance from usual, then platform key, then id.
function _byDistance(a, b) {
  return (b.distance - a.distance)
    || String(a.accountKey || '').localeCompare(String(b.accountKey || '')) || String(a.id).localeCompare(String(b.id));
}

// ── collectors: which connection answers for a series ────────────────────────

function _connFor(connections, platformKey, preferTeam) {
  const base = _stripKey(platformKey);
  const team = connections.find((c) => c.lane === 'team' && c.platformKey === base);
  const auto = connections.find((c) => c.lane === 'auto' && c.platformKey === platformKey);
  if (preferTeam && team) return team;
  return auto || team || null;
}

function _collector(conn) {
  if (!conn) return null;
  return {
    lane: conn.lane === 'team' ? 'team' : (conn.lane === 'import' ? 'import' : 'auto'),
    method: conn.method || null,
    device: conn.lastCollected ? conn.lastCollected.device || null : null,
    scheduled: conn.scheduled == null ? null : !!conn.scheduled,
    lastRun: conn.latestRun ? {
      at: conn.latestRun.at || conn.latestRun.finishedAt || null,
      outcome: conn.latestRun.outcome || conn.latestRun.status || null,
      detail: conn.latestRun.detail || null,
    } : null,
  };
}

function _grade(conn) {
  if (!conn) return null;
  if (conn.grade === 'stopped') return 'stopped';
  return conn.freshness === 'fresh' || conn.freshness === 'aging' || conn.freshness === 'stale' ? conn.freshness : null;
}

// ── passport (§4.1) ──────────────────────────────────────────────────────────

function _passport(o) {
  return {
    metric: { kind: o.kind, noun: o.noun, label: o.label || null },
    ...(o.corrected ? { corrected: true } : {}),
    whose: {
      platform: o.platform || null,
      ...(o.platformKey ? { platformKey: o.platformKey } : {}),
      ...(o.accountId ? { accountId: o.accountId } : {}),
      accountKey: o.accountKey || null,
      handle: o.handle || null,
      persona: o.persona || null,
      artist: o.artist || null,
      scope: o.scope || 'account',
    },
    value: { n: o.n == null ? null : o.n, display: o.display || null },
    period: o.period || { kind: 'point', label: null, from: null, to: null, days: null, recorded: true },
    asOf: {
      basis: o.asOfBasis || 'moment',
      dataDate: o.dataDate || null,
      capturedAt: o.capturedAt || null,
      grade: o.grade || null,
      expectedDays: o.expectedDays == null ? null : o.expectedDays,
      lagNormalDays: null,
    },
    exact: o.exact || { mark: null, inferred: false, step: 0, sample: null, precisionRecorded: true },
    compare: o.compare || null,
    collector: o.collector || null,
    absent: o.absent || null,
    context: o.context || null,
  };
}

function _exactOf(reading, platform, recordedSource) {
  const step = reading && reading.step ? reading.step : 0;
  const inferred = !!ROUNDING_INFERRED[_stripKey(platform)];
  // §10: a stored source of 'unknown', null or 'og_likes' is NOT recorded precision.
  const src = recordedSource === undefined ? (reading ? reading.source : null) : recordedSource;
  const precisionRecorded = src === 'exact' || src === 'rounded';
  return { mark: step > 0 ? 'rounded' : null, inferred: step > 0 && inferred, step, sample: null, precisionRecorded };
}

function _compareBlock(points, opts, basisLabel) {
  const cp = U.comparePassport(points, opts);
  cp.basisLabel = basisLabel || null;
  if (opts && opts.baseDate && cp.days != null && cp.days > U.USUAL_RULES.GAP_DAYS && cp.gapDays == null) cp.gapDays = cp.days;
  return cp;
}

// ── series evaluation ────────────────────────────────────────────────────────

// jumpCheck + usual + words for one series, or a `skip` reason.
function _evaluate(points, opts, anchor) {
  const o = { ...opts, endDate: anchor.day };
  const j = U.jumpCheck(points, o);
  const c = j.comparison;
  const weekStart = cs.addDays(anchor.day, -(BRIEF_RULES.WEEK_DAYS - 1));
  // A file's figure dated this week was not READ this week (FU-IMPORT F2).
  const readThisWeek = !!(c.new && c.new.date >= weekStart && c.new.source !== 'imported');
  return { j, c, u: j.usual, judgement: j.judgement, opts: o, readThisWeek, weekStart };
}

// PLAYS ARE NEWS ONLY WHEN THIS WEEK'S RATE MOVED (verifier round 2). For a
// plays counter the Rule-W change IS the weekly rate, and usual.js judges it
// against the median of the eight weeks before, so a song whose rate stepped
// up two weeks ago and held would stay "unusual" for weeks on its level alone.
// So a plays move the judge calls unusual is SUSTAINED — named in Steady,
// never a card — when the week before (the most recent usual hop, ending on
// this comparison's base) was itself outside the same usual on the same side,
// and this week's rate did not move further from it by at least the judge's
// own bar (the MAD band or the materiality floor, whichever is larger;
// step-aware: this week's lower bound against last week's upper bound).
// Otherwise the judge's word stands: it is this week's news.
// Elias Thorne, week ending Sep 21: "Pantomime" ≈ 567 a week after ≈ 523 the
// week to Sep 12 (usual ≈ +45): sustained. "Paper Lanterns" ≈ 1,159 a week
// after ≈ 638 (usual ≈ +718, so last week was usual): news.
function _playsStep(ev) {
  const { c, u, judgement: jd } = ev;
  const prev = u && u.hops && u.hops.length ? u.hops[0] : null;
  const bar = Math.max(jd.threshold || 0, jd.floor || 0, 1);
  const out = { newThisWeek: true, stepKnown: false, reason: 'no_prior_week', higher: null, prev: null, step: null, bar };
  if (!c.ok || !u || !u.ok || !prev || prev.to !== c.base.date) return out;
  const lo = (x) => (x.perWeekLo != null ? x.perWeekLo : x.perWeek);
  const hi = (x) => (x.perWeekHi != null ? x.perWeekHi : x.perWeek);
  // The side of usual (a plays rate is never negative, so the judge's sign of
  // the change cannot tell a surge from a slump).
  const med = u.median || 0;
  const higher = c.perWeek >= med;
  const pj = U.judge({
    ok: true, kind: u.kind, perWeek: prev.perWeek, perWeekLo: prev.perWeekLo, perWeekHi: prev.perWeekHi,
    new: { value: c.base.value, step: c.base.step || 0 },
  }, u);
  const step = higher ? lo(c) - hi(prev) : lo(prev) - hi(c);
  out.stepKnown = true;
  out.higher = higher;
  out.step = step;
  out.prev = { from: prev.from, to: prev.to, days: prev.days, perWeek: prev.perWeek, rounded: !!prev.rounded, unusual: !!pj.unusual };
  if (!pj.unusual || (prev.perWeek >= med) !== higher) { out.reason = 'prior_week_usual'; return out; }
  out.newThisWeek = step >= bar;
  out.reason = out.newThisWeek ? 'moved_further' : 'held';
  return out;
}

function _distance(judgement) {
  if (!judgement || !judgement.unusual) return null;
  const bar = Math.max(judgement.threshold || 0, judgement.floor || 0, 1);
  return judgement.deviation / bar;
}

function _evidence(points, opts, ev, ref) {
  const { list } = U.prepareReadings(points, ev.opts);
  const from = cs.addDays(ev.c.new ? ev.c.new.date : null, -BRIEF_RULES.EVIDENCE_DAYS);
  const pts = list.filter((r) => !from || r.date >= from).map((r) => ({
    date: r.date, at: r.at, value: r.value, step: r.step || 0, family: r.family,
  }));
  return {
    ref,
    points: pts,
    window: pts.length ? { from: pts[0].date, to: pts[pts.length - 1].date } : null,
    marks: {
      compare: ev.c.ok ? { from: ev.c.base.date, to: ev.c.new.date } : null,
      jump: ev.j.isJump ? { from: ev.c.base.date, to: ev.c.new.date } : null,
      switch: ev.c.switch ? { date: ev.c.switch.date, reason: ev.c.switch.reason } : null,
    },
  };
}

// ── the brief ────────────────────────────────────────────────────────────────

function _emptyBrief(accountId, reason) {
  return {
    ok: false, reason, accountId: accountId || null, artist: null, now: null, nowBasis: null, week: null,
    masthead: null,
    coverage: { summary: null, chips: [], all: [], mapDoor: null },
    missing: [],
    whatChanged: { head: 'What changed', meta: null, total: 0, shown: 0 },
    cards: [], alsoUnusual: [], moreUnusual: 0, moreUnusualList: [],
    postedThisWeek: null,
    steady: { headline: null, quiet: null, items: [], noMeasurableChange: [], tooNew: [], unchecked: [], caveat: null },
    needsYou: {
      captureNext: [], captureNextAll: [], captureAll: [], captureTotal: 0, captureSplit: null, captureNextMore: 0, captureNextReader: null,
      pitchesWaiting: { total: 0, bands: [], basis: null, titlesNote: null },
      results: { unseen: [], unseenCount: 0, olderImported: null, anomalies: [] },
      goalsOffPace: [], openTasks: [], emptyFooter: null,
    },
    ledger: [],
    notesGoals: { pinnedNotes: [], goals: [], openTasksCount: 0, tasksAvailable: false },
  };
}

/**
 * loadWeeklyBrief(db, { accountId, now?, lastSeen?, role? }) — see the header.
 *   now      the caller's clock (ISO); otherwise collector-status's dataset
 *            clock (the newest run or capture). Ages are measured from it.
 *   lastSeen the per-artist "last looked" instant (ISO). Without it nothing is
 *            marked new (`isNew` is null everywhere, no since-you-looked line).
 *   role     'writer' (default) | 'reader': readers get the one-sentence
 *            capture line and no Start actions.
 */
function loadWeeklyBrief(db, opts = {}) {
  const accountId = opts && opts.accountId;
  if (!db) return _emptyBrief(accountId, 'no_db');
  if (!accountId) return _emptyBrief(accountId, 'no_account');
  const artistRow = _artist(db, accountId);
  if (!artistRow) return _emptyBrief(accountId, 'unknown_artist');
  const artist = { id: artistRow.id, name: artistRow.name };
  const role = opts.role === 'reader' ? 'reader' : 'writer';
  const lastSeen = typeof opts.lastSeen === 'string' && Number.isFinite(Date.parse(opts.lastSeen)) ? opts.lastSeen : null;

  const clock = cs.resolveNow(db, opts.now);
  const now = clock.now;
  // perf U1: one collector status for the brief AND its capture queue. The
  // queue's pitch flags are this artist's (accountId-filtered); a status reads
  // only its own artist's flags, so it is the same status the default build
  // would give, and the queue receives exactly what it used to build itself.
  const flags = cs.misfiledPitchFlags(db, { now, accountId });
  const status = cs.loadCollectorStatus({ db, accountId, now: opts.now, flags });
  const artistStatus = (status.artists || [])[0] || { connections: [], counts: {}, flags: [] };
  const connections = artistStatus.connections || [];
  const queue = cq.loadCaptureQueue({ db, accountId, now: opts.now, flags, status });

  const anchor = _anchor(db, accountId);
  const out = _emptyBrief(accountId, null);
  out.ok = true;
  out.artist = artist;
  out.now = now;
  out.nowBasis = clock.basis;

  // Coverage and Needs you do not depend on readings: build them first.
  const coverage = _coverage(connections, now);
  out.coverage = coverage;

  if (!anchor) {
    out.reason = 'no_captures';
    out.masthead = {
      artist: artist.name, endDate: null, endLabel: null, ageDays: null, ageText: null, line: null,
      endsOnNote: null, lead: null, sinceLastSeen: null,
      firstRun: `No captures for ${artist.name} yet.`,
    };
    out.needsYou = _needsYou(db, { accountId, artist, now, connections, queue, coverage, missing: [], role });
    out.notesGoals = _notesGoals(db, accountId, now);
    return out;
  }

  const weekStart = cs.addDays(anchor.day, -(BRIEF_RULES.WEEK_DAYS - 1));
  out.week = { from: weekStart, to: anchor.day, days: BRIEF_RULES.WEEK_DAYS, anchorPlatform: anchor.platform };
  const since = _since(anchor.day);
  const accounts = _accounts(db, accountId);
  const posts = _posts(db, accountId);
  const ref = anchor.day;

  // 2026-09-27 optimize-16 u211 outbound-parity fix: stream readings are
  // capped at the brief's clock (`now`), matching sheets-sync's day cap (see
  // _streamService below), but the overall `anchor` can sit LATER when some
  // other platform (e.g. a social account) has a reading past `now`. Judging
  // a stream service's "read this week?" against that later anchor punishes
  // it for a cap it is required to respect — a service capped at `now` whose
  // newest reading falls in the week ending at `now` would wrongly read as
  // stale simply because Instagram, say, was read two days later. Streams (and
  // the per-song release family, which reads the same capped totals) are
  // judged against a stream-scoped anchor capped at `now`; every other family
  // keeps the real anchor (audience/social readings are never capped by `now`
  // — see _streamLanes / dashboard parity, which is a separate, correct rule).
  const nowDay = typeof now === 'string' ? now.slice(0, 10) : null;
  const streamAnchor = nowDay && nowDay < anchor.day ? { day: nowDay, platform: anchor.platform } : anchor;

  // ── judge every series ─────────────────────────────────────────────────────
  const judged = []; // { key, family, ev, points, meta }

  for (const acc of accounts) {
    if (!SOCIAL_ORDER.includes(acc.base) && acc.base !== 'spotify') continue;
    const points = _followerPoints(db, accountId, acc.platformKey, since);
    if (!points.some((p) => _num(p.value) != null)) continue;
    const rounding = AUDIENCE_ROUNDING[acc.base] || null;
    const ev = _evaluate(points, { kind: 'audience', rounding }, anchor);
    const measure = acc.base === 'youtube' || acc.base === 'youtubemusic' ? 'subscribers' : 'followers';
    judged.push({
      key: `audience:${acc.platformKey}`, family: 'audience', ev, points, acc,
      meta: { noun: measure, kind: measure, platform: acc.platformKey, rounding, preferTeam: acc.base === 'spotify' },
    });
  }

  const mlPoints = _monthlyListenerPoints(db, accountId, since);
  if (mlPoints.some((p) => _num(p.value) != null)) {
    // Spotify monthly listeners: a rolling gauge. usual.js needs the metric's
    // window to measure the swing; the passport says the window is NOT stored
    // (§10: only a stored 28-day label may say 28 days).
    const ev = _evaluate(mlPoints, { kind: 'rolling', window: '28d' }, anchor);
    judged.push({
      key: 'gauge:spotify_ml', family: 'gauge', ev, points: mlPoints,
      acc: accounts.find((a) => a.base === 'spotify') || { platformKey: 'spotify', base: 'spotify' },
      meta: { noun: 'monthly listeners', kind: 'monthly_listeners', platform: 'spotify', preferTeam: true, windowRecorded: false },
    });
  }

  const applePoints = _applePlayPoints(db, accountId, since);
  if (applePoints.some((p) => _num(p.value) != null)) {
    const ev = _evaluate(applePoints, { kind: 'rolling' }, anchor);
    judged.push({
      key: 'gauge:apple_plays_28d', family: 'gauge', ev, points: applePoints,
      acc: { platformKey: 'apple', base: 'apple' },
      meta: { noun: 'plays, last 28 days', kind: 'plays', platform: 'apple', preferTeam: true, windowRecorded: true, windowDays: 28 },
    });
  }

  // The one streams definition (numbers-17): every service's gain is measured
  // over ITS OWN window. The steady items and cards below take that window as
  // their comparison base (opts.baseDate), so the brief prints one number per
  // service everywhere (ledger, steady, cards, menu bar).
  const cum = _cumulativeLanes(db, accountId, nowDay);
  const weekly = WS.weeklyStreamsChange(cum.lanes, { windowDays: 7, endDay: nowDay || undefined });

  const streams = {};
  for (const svc of STREAM_SERVICES) {
    const s = _streamService(db, accountId, svc, since, nowDay);
    if (!s.totals.length) continue;
    streams[svc] = s;
    const rounding = STREAM_ROUNDING[svc] || null;
    const pw = WS.platformWeek(weekly, svc);
    const baseDate = pw && pw.gain != null && !pw.stale && pw.fromDate ? pw.fromDate : null;
    const ev = _evaluate(s.totals, baseDate ? { kind: 'cumulative', rounding, baseDate } : { kind: 'cumulative', rounding }, streamAnchor);
    // A service window longer than the gap threshold is still said to be one
    // (the shared-base lag rule would call it 0 days late).
    if (baseDate && ev.c.ok && ev.c.days > U.USUAL_RULES.GAP_DAYS) { ev.c.gap = true; ev.c.gapDays = ev.c.days; }
    judged.push({
      key: `streams:${svc}`, family: 'streams', ev, points: s.totals, acc: { platformKey: svc, base: svc },
      meta: { noun: 'plays', kind: 'streams', platform: svc, rounding, preferTeam: true, service: s },
    });
    for (const song of s.songs) {
      if (song.points.length < 2) continue;
      const sev = _evaluate(song.points, { kind: 'cumulative', rounding }, streamAnchor);
      if (!sev.readThisWeek || !sev.judgement.unusual) continue; // songs surface only when unusual
      judged.push({
        key: `release:${svc}:${song.releaseId}`, family: 'release', ev: sev, points: song.points,
        acc: { platformKey: svc, base: svc },
        meta: { noun: 'plays', kind: 'streams', platform: svc, rounding, preferTeam: true, song },
      });
    }
  }

  // A move is this week's news only when it was read this week and is
  // unusual; for plays (a service's, or one song's) the rate must also have
  // moved THIS week (_playsStep). A rate that stepped up earlier and held is
  // `sustained`: named in Steady, never a card.
  for (const s of judged) {
    const unusual = !!(s.ev.readThisWeek && s.ev.judgement.unusual);
    s.step = unusual && (s.family === 'streams' || s.family === 'release') ? _playsStep(s.ev) : null;
    s.sustained = !!(s.step && !s.step.newThisWeek);
    s.news = unusual && !s.sustained;
  }

  // ── cards ──────────────────────────────────────────────────────────────────
  // Order (verifier round 2): rank the series moves first; fold posts ONLY
  // into audience cards that finish in the top CARD_CAP; then pick the best
  // post from what is left; then rank everything again. A folded card that
  // the best post pushes below the cap keeps its fold (_alsoRow names it), so
  // a post is never spent without being shown.
  const candidates = [];
  for (const s of judged) {
    if (!s.news) continue;
    candidates.push(_seriesCard(s, { artist, anchor, ref, connections, posts, lastSeen, accountId }));
  }
  candidates.sort(_byDistance);

  const perf = PP.loadPostPerformance(db, accountId, { asOf: anchor.day, refYear: Number(anchor.day.slice(0, 4)) });
  const allResults = perf.results || [];
  const postById = new Map(posts.map((p) => [Number(p.id), p]));
  const keyOf = (id) => { const p = postById.get(Number(id)); return p && p.creativeKey ? p.creativeKey : `p:${id}`; };
  const inWeek = (day) => !!day && day >= weekStart && day <= anchor.day;

  // A clip is said once (see the header): an upload's identity is its
  // creative (Content's grouping) plus Content's same-creative suggestion.
  const suggested = _suggestedSame(posts);
  const identity = (id) => [keyOf(id), suggested.has(Number(id)) ? `s:${suggested.get(Number(id))}` : null].filter(Boolean);
  const spent = new Set();
  const isSpent = (id) => identity(id).some((k) => spent.has(k));

  // Fold: a post named in a same-account audience card's timing note (the
  // note already bounds it to the card's interval), only for the cards that
  // finish in the top CARD_CAP of the series ranking. Higher-ranked cards
  // fold first, and a clip folds into one card at most.
  const foldOrder = candidates.slice(0, BRIEF_RULES.CARD_CAP)
    .filter((c) => c.family === 'audience' && c.timing && c.timing.posts.length);
  for (const card of foldOrder) {
    const named = new Set(card.timing.posts.map((p) => Number(p.id)));
    const inCard = allResults.filter((r) => r.platform === card.accountKey && named.has(Number(r.postId))
      && _clearsBar(r) && !isSpent(r.postId))
      .sort(PP.compareByUsual);
    if (!inCard.length) continue;
    const r = inCard[0];
    const crKey = keyOf(r.postId);
    const crResults = allResults.filter((x) => keyOf(x.postId) === crKey);
    // §10: the folded figure is the creative's lead upload, with its own chip,
    // chosen among the uploads posted between the card's two readings (a
    // caption reposted months earlier is the same creative in Content, but
    // never "around the same time").
    const from = card.readings.base.date;
    const to = card.readings.new.date;
    const near = crResults.filter((x) => x.publish && x.publish.day >= from && x.publish.day <= to);
    const group = PP.groupPerformance(near.length ? near : [r]);
    const shown = group.lead && _clearsBar(group.lead) ? group.lead : r;
    card.folded = _foldedPost(shown, postById.get(Number(shown.postId)), {
      artist, anchor, ref, card, accounts, connections, named: r, creative: { key: crKey, group, results: near.length ? near : [r] },
    });
    for (const x of crResults) for (const k of identity(x.postId)) spent.add(k);
  }

  // One "best post" card (§4.6 "best post" = the highest SAME-AGE ratio):
  // this week's creatives (BRIEF_RULES.PRE_WEEK_POST_DAYS) that were not said
  // above, each judged by groupPerformance(...).best, at or over the outlier
  // bar. An ages-differ ratio is fold-only (see the header).
  const firstRead = _firstReads(db, accountId);
  const preFrom = cs.addDays(weekStart, -BRIEF_RULES.PRE_WEEK_POST_DAYS);
  const belongs = (r) => {
    if (!r.publish || !r.figure || !inWeek(r.figure.date)) return false;
    if (inWeek(r.publish.day)) return true;
    return r.publish.day >= preFrom && r.publish.day < weekStart && inWeek(firstRead.get(Number(r.postId)));
  };
  const bestPick = _creatives(allResults.filter(belongs), postById)
    .filter((cr) => cr.group.best && cr.group.best.ratio >= OUTLIER_MULTIPLE && !cr.results.some((x) => isSpent(x.postId)))
    .map((cr) => ({ cr, beforeWeek: !cr.results.some((x) => inWeek(x.publish.day)) }))
    // This week's posts first: a pre-week post never outranks them.
    .sort((a, b) => (Number(a.beforeWeek) - Number(b.beforeWeek))
      || PP.compareByUsual(a.cr.group.best, b.cr.group.best) || String(a.cr.key).localeCompare(String(b.cr.key)))[0] || null;
  if (bestPick) {
    const cr = bestPick.cr;
    // §10: the card shows the creative's lead upload and its chip.
    const shown = cr.group.lead && _clearsBar(cr.group.lead) ? cr.group.lead : cr.group.best;
    candidates.push(_postCard(shown, postById.get(Number(shown.postId)), {
      artist, anchor, ref, accounts, connections, lastSeen, accountId, weekStart, creative: cr,
      best: cr.group.best, beforeWeek: bestPick.beforeWeek,
    }));
  }

  // A pre-week post ranks after every one of this week's subjects.
  candidates.sort((a, b) => (Number(!!a.beforeWeek) - Number(!!b.beforeWeek)) || _byDistance(a, b));
  candidates.forEach((c, i) => { c.rank = i + 1; });
  out.cards = candidates.slice(0, BRIEF_RULES.CARD_CAP);
  out.alsoUnusual = candidates.slice(BRIEF_RULES.CARD_CAP, BRIEF_RULES.CARD_CAP + BRIEF_RULES.ALSO_CAP).map(_alsoRow);
  out.moreUnusual = Math.max(0, candidates.length - BRIEF_RULES.CARD_CAP - BRIEF_RULES.ALSO_CAP);
  // Past rank 8 a move is still named (a disclosure, never silently dropped).
  out.moreUnusualList = candidates.slice(BRIEF_RULES.CARD_CAP + BRIEF_RULES.ALSO_CAP).map(_alsoRow);
  out.whatChanged = {
    head: 'What changed',
    total: candidates.length,
    shown: out.cards.length,
    meta: candidates.length
      ? `${out.cards.length} of ${_plural(candidates.length, 'unusual move', 'unusual moves')}`
      : null,
  };

  // ── missing, steady, posted, ledger, needs you, notes ─────────────────────
  out.missing = _missing(judged, { anchor, ref, queue, connections, role, accountId });
  out.steady = _steady(judged, { artist, anchor, ref, cards: candidates, connections });
  out.postedThisWeek = _postedThisWeek(perf.results || [], postById, { anchor, ref, weekStart, accounts, artistName: artist.name });
  out.ledger = _ledger(judged, { artist, anchor, ref, connections, accounts, streams, cards: candidates, cum, weekly, db, accountId });
  out.needsYou = _needsYou(db, { accountId, artist, now, connections, queue, coverage, missing: out.missing, role });
  out.notesGoals = _notesGoals(db, accountId, now);
  out.masthead = _masthead({
    artist, anchor, now, lastSeen, cards: candidates, missing: out.missing, needsYou: out.needsYou, role, connections,
  });
  return out;
}

// ── masthead ────────────────────────────────────────────────────────────────

function _masthead({ artist, anchor, now, lastSeen, cards, missing, needsYou, role, connections }) {
  const ageDays = cs.dayDiff(anchor.day, now);
  const ageText = ageDays == null ? null : cs.ageWords(Math.max(0, ageDays));
  const endLabel = `Week ending ${cs.fmtWeekdayDay(anchor.day, now)}`;
  const nUnusual = cards.length;
  const nMissing = missing.length;
  // One count for both roles: every capture-queue item (the Connections queue
  // header's total; _needsYou THE COUNT). A reader's captureNext is empty (no
  // Start actions), but the captures still to do are the same.
  const nCapture = needsYou.captureTotal != null ? needsYou.captureTotal : (needsYou.captureNextAll || needsYou.captureNext).length;
  const parts = [
    nUnusual ? _plural(nUnusual, 'unusual move', 'unusual moves') : 'No unusual moves',
    nMissing ? _plural(nMissing, 'thing missing', 'things missing') : null,
    nCapture ? _plural(nCapture, 'capture to do', 'captures to do') : null,
  ].filter(Boolean);
  const readerParts = [parts[0], parts[1] || null,
    nCapture ? `waiting on ${_plural(nCapture, 'team capture', 'team captures')}` : null].filter(Boolean);
  let sinceLastSeen = null;
  if (lastSeen) {
    // 1.9 E Task 8: the count and the sentence are the one since-last answer's
    // (since-last-read-model.js); the changes are this brief's own cards.
    const newCaptures = SL.newCapturesSince(connections, lastSeen);
    const newChanges = cards.filter((c) => c.isNew === true).length;
    sinceLastSeen = {
      since: lastSeen,
      newCaptures,
      newChanges,
      text: `${SL.sinceSentence(lastSeen, newCaptures, now)} · ${_plural(newChanges, 'new change', 'new changes')}`,
    };
  }
  return {
    artist: artist.name,
    endDate: anchor.day,
    endLabel,
    ageDays,
    ageText,
    line: ageText ? `${endLabel} · ${ageText}` : endLabel,
    endsOnNote: `Ends on this artist's newest capture (${_platformName(anchor.platform)}, ${_fmtDay(anchor.day, now)}).`,
    lead: { unusual: nUnusual, missing: nMissing, captures: nCapture, text: parts.join(' · '), readerText: readerParts.join(' · ') },
    leadText: role === 'reader' ? readerParts.join(' · ') : parts.join(' · '),
    sinceLastSeen,
    firstRun: null,
  };
}

// ── cards ───────────────────────────────────────────────────────────────────

function _kicker(platform, acc, kindWord) {
  return {
    platform: _stripKey(platform),
    platformName: _platformName(platform),
    account: acc && acc.handleText ? acc.handleText : null,
    persona: acc && acc.persona ? acc.persona : null,
    kind: kindWord,
  };
}

function _isNew(at, lastSeen) {
  if (!lastSeen) return null;
  const t = Date.parse(String(at || ''));
  if (!Number.isFinite(t)) return null;
  return t > Date.parse(lastSeen);
}

function _seriesCard(s, ctx) {
  const { ev, meta, acc } = s;
  const { c, u, judgement: jd } = ev;
  const conn = _connFor(ctx.connections, meta.platform, meta.preferTeam);
  const pname = _platformName(meta.platform);
  const ref = ctx.ref;
  const rounded = !!c.rounded;
  const pct = fmtPct(c.change, c.base.value, rounded);
  const words = { platform: _stripKey(meta.platform), refYear: Number(ref.slice(0, 4)) };
  const readings = {
    base: { date: c.base.date, value: c.base.value, at: c.base.at, step: c.base.step || 0 },
    new: { date: c.new.date, value: c.new.value, at: c.new.at, step: c.new.step || 0 },
    days: c.days,
    text: fmtCompare(c.base.date, c.new.date, ref),
  };
  const over = c.over ? ` over ${c.days} days (about ${fmtSigned(c.perWeek)} a week)` : '';
  const approx = rounded ? `${APPROX}${THIN}` : '';
  // A level carries ≈ when its own reading is display-rounded (step > 0), so
  // "from ≈ 6,260 … to ≈ 6,720" matches the ledger's "≈ 6,720" (§4.2).
  const lvl = (r) => (r ? `${(r.step > 0 || (r.step == null && rounded)) ? `${APPROX}${THIN}` : ''}${fmtCount(r.value)}` : null);
  let kind;
  let kindWord;
  let headline;
  let door;
  let timing = null;
  let timingReason = null;
  let figure2 = null;
  // 2026-09-27 optimize-16 today item 1: an "also unusual" row for a
  // release/streams card has no account handle (it is artist-level — see
  // brief-view.js _accountCardHTML's own comment), so its row needs an
  // honest fallback name. The release's own title is that fallback; null
  // for every other kind (never invented for audience/gauge cards).
  let releaseTitle = null;
  const tone = s.family === 'gauge' ? null : (jd.direction === 'up' ? 'good' : (jd.direction === 'down' ? 'bad' : null));

  if (s.family === 'audience') {
    kind = 'audience';
    kindWord = 'Audience';
    const who = acc.handleText ? `on ${acc.handleText}` : (acc.persona ? `for ${acc.persona}` : '');
    const verb = c.change >= 0 ? 'rose' : 'fell';
    headline = `${pname} ${meta.noun}${who ? ' ' + who : ''} ${verb} ${approx}${fmtSigned(c.change)}${over}, from ${lvl(c.base)} on ${_fmtDay(c.base.date, ref)} to ${lvl(c.new)} on ${_fmtDay(c.new.date, ref)}${pct ? ` (${pct})` : ''}.`;
    const acctPosts = ctx.posts.filter((p) => p.platform_key === meta.platform)
      .map((p) => ({ id: p.id, publishedAt: p.published_at, type: p.post_type, caption: p.caption }));
    const tn = T.timingNote(s.points, acctPosts, u, { ...ev.opts, refYear: words.refYear });
    if (tn.ok) {
      timing = {
        lead: tn.lead,
        baseRateText: tn.baseRateText,
        parts: tn.parts,
        interval: tn.interval,
        posts: tn.posts.map((p) => ({ id: p.id, date: p.date, precision: p.precision || null, type: p.type, typeWord: p.typeWord })),
        context: tn.context,
      };
    }
    door = { route: 'explore', params: { section: 'audience', platform: meta.platform, metric: meta.kind, from: c.base.date, to: c.new.date }, label: `Open ${pname} in Audience` };
  } else if (s.family === 'gauge') {
    kind = 'listener_gauge';
    kindWord = 'Streaming';
    const noun = meta.noun;
    headline = `${pname} ${noun} were ${lvl(c.new)} as of ${_fmtDay(c.new.date, ref)}, vs ${lvl(c.base)} on ${_fmtDay(c.base.date, ref)}${pct ? ` (${pct})` : ''}.`;
    timingReason = 'not_a_posting_account';
    door = { route: 'explore', params: { section: 'audience', subsection: 'listeners', platform: meta.platform, metric: meta.kind }, label: 'Open listeners in Audience' };
  } else if (s.family === 'streams') {
    kind = 'streams';
    kindWord = 'Streaming';
    const n = Object.keys(c.new && s.points.length ? s.points[s.points.length - 1].parts || {} : {}).length;
    const own = _ownWeek(s.points, c, { platform: meta.platform, ref, artist: ctx.artist, conn });
    figure2 = own;
    // A partial own figure names its sample ("78 of 81 songs"); its passport
    // carries the ◐ mark (exact.mark 'partial', sample {n, of}).
    const tail = own ? ` ${pname}'s own 7-day figure (cross-check): ${fmtCount(own.value)}, through ${_fmtDay(own.date, ref)}.` : '';
    headline = `${pname} plays across ${_plural(n, 'song', 'songs')}: ${approx}${fmtSigned(c.change)} over ${c.days} days (${fmtCompare(c.base.date, c.new.date, ref)})${c.over ? `, about ${fmtSigned(c.perWeek)} a week` : ''}.${tail}`;
    timingReason = 'not_a_posting_account';
    door = { route: 'music', params: { section: 'catalog', service: meta.platform }, label: 'Open the catalog' };
  } else {
    kind = 'release';
    kindWord = 'Release';
    const song = meta.song;
    const title = song.title ? `"${song.title}"` : 'A song';
    releaseTitle = song.title || null;
    const last = s.points[s.points.length - 1];
    const own = last && last.own != null && last.date === c.new.date ? { value: last.own, date: last.date } : null;
    figure2 = own ? { value: own.value, date: own.date, source: 'platform_own_7d' } : null;
    const tail = own ? ` ${pname}'s own 7-day figure (cross-check): ${fmtCount(own.value)}, through ${_fmtDay(own.date, ref)}.` : '';
    headline = `${title}: between the ${_fmtDay(c.base.date, ref)} and ${_fmtDay(c.new.date, ref)} readings it gained ${approx}${fmtSigned(c.change)} ${pname} plays${c.over ? ` (about ${fmtSigned(c.perWeek)} a week)` : ''}.${tail}`;
    timingReason = 'not_a_posting_account';
    door = { route: 'music', params: { section: 'release', releaseId: song.releaseId, service: meta.platform }, label: 'Open the release' };
  }

  const ladder = W.ladderPhrase(c, u, jd, words);
  const usualLine = W.usualSentence(u, words);
  const jump = T.jumpWords(ev.j, words);
  const recordedSource = s.family === 'audience' ? (c.new ? c.new.source : null) : (s.family === 'gauge' ? null : 'exact');
  const period = s.family === 'gauge'
    ? (meta.windowRecorded
      ? { kind: 'window', label: `last ${meta.windowDays} days`, from: cs.addDays(c.new.date, -(meta.windowDays - 1)), to: c.new.date, days: meta.windowDays, recorded: true }
      : { kind: 'window', label: null, from: null, to: c.new.date, days: null, recorded: false })
    : { kind: 'point', label: null, from: null, to: null, days: null, recorded: true };
  const passport = _passport({
    kind: meta.kind,
    noun: s.family === 'release' ? `plays of ${meta.song.title || 'a song'}` : meta.noun,
    platform: _stripKey(meta.platform),
    accountKey: s.family === 'audience' ? meta.platform : null,
    handle: acc && acc.handle ? acc.handle : null,
    persona: acc && acc.persona ? acc.persona : null,
    artist: ctx.artist.name,
    scope: s.family === 'audience' ? 'account' : 'artist',
    n: c.change,
    display: `${approx}${fmtSigned(c.change)}`,
    period,
    asOfBasis: s.family === 'gauge' && meta.windowRecorded ? 'through' : 'moment',
    dataDate: c.new.date,
    capturedAt: c.new.at,
    grade: _grade(conn),
    expectedDays: conn ? conn.expectedDays : null,
    exact: _exactOf(c.new, meta.platform, recordedSource),
    compare: _compareBlock(s.points, ev.opts, readings.text),
    collector: _collector(conn),
    context: timing ? timing.context : null,
  });
  const id = s.key;
  return {
    id,
    kind,
    family: s.family,
    jump: !!ev.j.isJump,
    rank: null,
    distance: _distance(jd),
    accountKey: s.family === 'audience' ? meta.platform : meta.platform,
    platform: _stripKey(meta.platform),
    tone,
    isNew: _isNew(c.new.at || c.new.date, ctx.lastSeen),
    kicker: _kicker(meta.platform, acc, kindWord),
    headline,
    change: { value: c.change, text: W.changeText(c, { refYear: words.refYear, noun: s.family === 'audience' ? meta.noun : undefined }), perWeek: c.perWeek, pct, rounded },
    releaseTitle,
    readings,
    usualLine,
    ladder,
    jumpWords: jump,
    timing,
    timingReason,
    note: timing ? { first: timing.lead, more: timing.baseRateText } : null,
    folded: null,
    figure2,
    evidence: _evidence(s.points, ev.opts, ev, {
      accountId: ctx.accountId, platformKey: meta.platform, series: s.family === 'gauge' ? meta.kind : (s.family === 'audience' ? 'followers' : 'streams'),
      releaseId: meta.song ? meta.song.releaseId : null, kind: ev.opts.kind,
    }),
    passport,
    door,
  };
}

// The service's own 7-day figure at the newest capture. When some songs that
// capture read carry no 7-day figure, the sum is PARTIAL: its words name the
// sample ("Spotify's own figure, 78 of 81 songs") and its passport carries
// the ◐ mark (exact.mark 'partial', sample {n, of}) — §1.1, §4.1.
function _ownWeek(points, c, o = {}) {
  const last = points.find((p) => p.date === c.new.date);
  if (!last || !last.own || !last.own.n) return null;
  const partial = last.own.n < last.own.of;
  const sample = { n: last.own.n, of: last.own.of, ceiling: null };
  const pname = _platformName(o.platform || 'spotify');
  const sampleText = partial ? `${fmtCount(sample.n)} of ${_plural(sample.of, 'song', 'songs')}` : null;
  const sourceText = `${pname}'s own figure${sampleText ? `, ${sampleText}` : ''}`;
  return {
    value: last.own.sum,
    date: last.date,
    source: 'platform_own_7d',
    partial,
    sample,
    sampleText,
    sourceText,
    text: `${fmtCount(last.own.sum)} in the 7 days to ${_fmtDay(last.date, o.ref || last.date)} (${sourceText})`,
    passport: _passport({
      kind: 'streams', noun: 'plays, last 7 days', platform: _stripKey(o.platform || 'spotify'),
      artist: o.artist ? o.artist.name : null, scope: 'artist',
      n: last.own.sum, display: fmtCount(last.own.sum),
      period: { kind: 'window', label: 'last 7 days', from: cs.addDays(last.date, -6), to: last.date, days: 7, recorded: true },
      asOfBasis: 'through', dataDate: last.date, capturedAt: last.at || null,
      grade: _grade(o.conn), expectedDays: o.conn ? o.conn.expectedDays : null,
      exact: { mark: partial ? 'partial' : null, inferred: false, step: 0, sample: partial ? sample : null, precisionRecorded: true },
      compare: null,
      collector: _collector(o.conn),
    }),
  };
}

// The figure of a post as post-performance states it: `label` is §4.6's
// metric label, verbatim ("likes (Facebook doesn't report views for photos
// and text posts)"), `note` its bare reason; both null-safe for views.
function _postFigure(r) {
  if (!r || !r.figure) return null;
  return {
    value: r.figure.value, date: r.figure.date, capturedAt: r.figure.capturedAt,
    noun: r.metric ? r.metric.noun : null,
    label: r.metric ? r.metric.label : null,
    note: r.metric ? r.metric.note || null : null,
  };
}

function _postPassport(r, post, ctx, acc) {
  const f = r.figure;
  return _passport({
    kind: r.metric ? r.metric.key : 'views',
    noun: r.metric ? r.metric.noun : 'views',
    label: r.metric ? r.metric.label : null,
    platform: r.basePlatform,
    accountKey: r.platform,
    handle: acc && acc.handle ? acc.handle : null,
    persona: acc && acc.persona ? acc.persona : null,
    artist: ctx.artist.name,
    scope: 'account',
    n: f ? f.value : null,
    display: f ? fmtCount(f.value) : null,
    dataDate: f ? f.date : null,
    capturedAt: f ? f.capturedAt : null,
    exact: { mark: null, inferred: false, step: 0, sample: null, precisionRecorded: null },
    compare: {
      basis: r.basis,
      ratio: r.ratio,
      usual: r.baseline ? { median: r.baseline.median, n: r.baseline.n, window: r.baseline.window, kind: r.baseline.kind } : null,
      basisLabel: r.words ? r.words.basisText : null,
    },
    absent: f ? null : { reason: 'not_captured_yet', detail: null },
  });
}

// §4.2 publish days. A date post-performance marks 'estimated' (worked back
// from a platform's relative label, e.g. Facebook's "5d") prints "~Sep 16" in
// compact lists and "~Sep 16 · estimated" in full forms. The relative label
// itself is not stored with the post, so it is never quoted (no invented
// "from "5d""). 'exact' and 'day' dates print "Sep 16".
function _pubDayText(publish, ref, full) {
  if (!publish || !publish.day) return null;
  const d = _fmtDay(publish.day, ref);
  if (publish.precision !== 'estimated') return d;
  return full ? `~${d} · estimated` : `~${d}`;
}

// r is the upload the fold SHOWS (the creative's lead, §10); ctx.named is the
// upload the card's timing note names (the same one unless the owner grouped
// uploads across platforms in Content). The best upload is data for the post
// page's door, never a phrase on the card.
function _foldedPost(r, post, ctx) {
  const words = r.words || {};
  const acc = (ctx.accounts || []).find((a) => a.platformKey === r.platform) || null;
  const conn = _connFor(ctx.connections || [], r.platform, false);
  const passport = _postPassport(r, post, ctx, acc);
  passport.asOf.grade = _grade(conn);
  passport.collector = _collector(conn);
  const named = ctx.named || r;
  const cr = ctx.creative || null;
  const others = cr ? cr.results.filter((x) => Number(x.postId) !== Number(r.postId)) : [];
  const otherNames = Array.from(new Set(others.map((x) => _platformName(x.basePlatform))));
  const caption = _clip(post && post.caption, BRIEF_RULES.CAPTION_MAX);
  const publishedText = _pubDayText(r.publish, ctx.ref, false);
  const f = r.figure;
  // One sentence for a row that shows the fold without the card's figure
  // block (an Also row, _alsoRow).
  const sentence = `Around the same time: the ${publishedText ? `${publishedText} ` : ''}${r.typeWord || 'post'}`
    + `${caption ? ` "${caption}"` : ''}${f ? ` reached ${fmtCount(f.value)} ${r.metric ? r.metric.label : 'views'} by ${_fmtDay(f.date, ctx.ref)}` : ''}`
    + `${words.display ? `, ${words.display}` : ''}.`;
  return {
    postId: r.postId,
    namedPostId: named.postId,
    namedPlatform: named.platform,
    leadPostId: cr && cr.group.lead ? cr.group.lead.postId : r.postId,
    bestPostId: cr && cr.group.best ? cr.group.best.postId : null,
    uploads: cr ? cr.results.length : 1,
    alsoOnText: otherNames.length ? `Also posted on ${_join(otherNames)}.` : null,
    platform: r.platform,
    typeWord: r.typeWord,
    publishedDay: r.publish ? r.publish.day : null,
    publishedPrecision: r.publish ? r.publish.precision : null,
    publishedText,
    caption,
    label: 'around the same time',
    sentence,
    creativeKey: post && post.creativeKey ? post.creativeKey : `p:${r.postId}`,
    figure: _postFigure(r),
    metricLabel: r.metric ? r.metric.label : null,
    basis: r.basis,
    ratio: r.ratio,
    badge: words.badge || null,
    words: words.display || null,
    agesDiffer: r.basis === PP.BASIS.AGES_DIFFER,
    passport,
    door: { route: 'content', params: { postId: r.postId }, label: 'Open this post in Content' },
  };
}

function _postCard(r, post, ctx) {
  const acc = ctx.accounts.find((a) => a.platformKey === r.platform) || null;
  const conn = _connFor(ctx.connections, r.platform, false);
  const words = r.words || {};
  const caption = _clip(post && (post.caption || post.title), BRIEF_RULES.CAPTION_MAX);
  const f = r.figure;
  // §4.6: the metric LABEL, verbatim from post-performance ("likes (Facebook
  // doesn't report views for photos and text posts)"; plain "views" otherwise).
  const metricLabel = r.metric ? r.metric.label : 'views';
  // T4 names the publish day; a post from before the week says so
  // (BRIEF_RULES.PRE_WEEK_POST_DAYS).
  const beforeWeek = !!ctx.beforeWeek;
  // An estimated day is marked in full: "posted ~Sep 16 · estimated," (§4.2).
  const postedText = _pubDayText(r.publish, ctx.ref, true);
  const posted = postedText ? `, posted ${postedText}${beforeWeek ? ', before this week' : ''},` : '';
  const headline = `The ${r.typeWord || 'post'}${caption ? ` "${caption}"` : ''}${posted} reached ${fmtCount(f.value)} ${metricLabel} by ${_fmtDay(f.date, ctx.ref)}, ${words.display}.`;
  // The creative's other uploads (Content's grouping), named, never added.
  // §10: the best upload is the post page's ("best: Facebook 485×"); the
  // card carries only its id, for the door.
  const cr = ctx.creative || null;
  const best = ctx.best || r;
  const others = cr ? cr.results.filter((x) => Number(x.postId) !== Number(r.postId)) : [];
  const otherNames = Array.from(new Set(others.map((x) => _platformName(x.basePlatform))));
  const group = cr && others.length ? {
    key: cr.key,
    uploads: cr.results.length,
    leadPostId: cr.group.lead ? cr.group.lead.postId : null,
    bestPostId: cr.group.best ? cr.group.best.postId : null,
    others: others.map((x) => ({ postId: x.postId, platform: x.platform, basePlatform: x.basePlatform })),
    alsoOnText: `Also posted on ${_join(otherNames)}.`,
  } : null;
  const passport = _postPassport(r, post, ctx, acc);
  passport.asOf.grade = _grade(conn);
  passport.collector = _collector(conn);
  return {
    id: `post:${r.postId}`,
    kind: 'post',
    family: 'post',
    jump: false,
    rank: null,
    // Ranked by the creative's best same-age ratio (§4.6 "best post").
    distance: best.ratio / OUTLIER_MULTIPLE,
    beforeWeek,
    accountKey: r.platform,
    platform: r.basePlatform,
    tone: null,
    // New = the READING the claim rests on arrived after the last look.
    isNew: _isNew(f.capturedAt || (post && post.published_at), ctx.lastSeen),
    kicker: _kicker(r.platform, acc, 'New post'),
    headline,
    change: null,
    readings: null,
    usualLine: words.usual ? `Usual: ${words.usual.replace(/^usual /, '')}` : null,
    ladder: null,
    jumpWords: null,
    timing: null,
    timingReason: 'post_card',
    note: words.basisText ? { first: words.basisText, more: null } : null,
    folded: null,
    figure2: null,
    post: {
      postId: r.postId, typeWord: r.typeWord, caption, publishedDay: r.publish ? r.publish.day : null,
      publishedPrecision: r.publish ? r.publish.precision : null,
      publishedText: postedText,
      beforeWeek,
      creativeKey: cr ? cr.key : (post && post.creativeKey ? post.creativeKey : `p:${r.postId}`),
      figure: _postFigure(r), metricLabel, basis: r.basis, ratio: r.ratio, badge: words.badge || null, compact: words.compact || null,
      group,
    },
    evidence: {
      ref: { accountId: ctx.accountId || null, platformKey: r.platform, series: 'post_vs_usual', postId: r.postId, kind: 'bars' },
      points: [],
      bars: r.baseline ? { post: f.value, usual: r.baseline.median, lo: r.baseline.range.lo, hi: r.baseline.range.hi } : null,
      window: r.baseline ? r.baseline.window : null,
      marks: {},
    },
    passport,
    door: { route: 'content', params: { postId: r.postId }, label: 'Open this post in Content' },
  };
}

// A row below the cards. A card that folded a post and then fell below the
// cap (the best post outranked it) keeps its fold and names it in its
// sentence: a folded post is never spent without being shown.
function _alsoRow(card) {
  const foldedText = card.folded ? card.folded.sentence : null;
  return {
    id: card.id,
    kind: card.kind,
    rank: card.rank,
    platform: card.platform,
    accountKey: card.accountKey,
    kicker: card.kicker,
    // 2026-09-27 optimize-16 today item 1: the row's own figure (a signed
    // delta chip) and its artist-level fallback name — verbatim from the
    // card, nothing recomputed. A post card carries no `change` (its figure
    // is the multiplier already drawn on its lead card, not this list).
    change: card.change || null,
    releaseTitle: card.releaseTitle || null,
    sentence: foldedText ? `${card.headline} ${foldedText}` : card.headline,
    sub: card.readings ? `${card.readings.text} · ${card.usualLine || ''}`.replace(/ · $/, '') : (card.usualLine || null),
    folded: card.folded || null,
    foldedText,
    passport: card.passport,
    door: card.door,
  };
}

// ── what's missing (§5.2 Coverage, at most 4 lines, each with its action) ────

function _missing(judged, { ref, queue, connections, role }) {
  const lines = [];
  // 1 · source switches inside the week (same platform, same day: one line).
  const switches = new Map();
  for (const s of judged) {
    if (s.family !== 'audience') continue;
    const c = s.ev.c;
    if (c.ok || !c.switch || c.switch.date < s.ev.weekStart) continue;
    const key = `${s.acc.base}|${c.switch.date}|${c.base ? c.base.family : ''}`;
    if (!switches.has(key)) switches.set(key, { base: s.acc.base, date: c.switch.date, from: c.base ? c.base.family : null, accounts: [] });
    switches.get(key).accounts.push(s.acc);
  }
  for (const sw of switches.values()) {
    const pname = _platformName(sw.base);
    const n = sw.accounts.length;
    const who = n > 1 ? ` (${n} accounts)` : (sw.accounts[0].handleText ? ` ${sw.accounts[0].handleText}` : '');
    const text = sw.from === 'og_likes'
      ? `↻ ${pname}${who} now reports followers instead of page likes (from ${_fmtDay(sw.date, ref)}). No change is shown across the switch.`
      : `↻ ${pname}${who}: the follower count changed source on ${_fmtDay(sw.date, ref)}. No change is shown across the switch.`;
    lines.push({
      key: `switch:${sw.base}:${sw.date}`,
      kind: 'source_switch',
      platform: sw.base,
      date: sw.date,
      accounts: sw.accounts.map((a) => a.platformKey),
      text,
      action: { label: 'Why', route: 'explore', params: { section: 'audience', platform: sw.base }, writerOnly: false },
    });
  }
  // 2 · skipped steps: a required kind the last capture skipped (capture-queue
  //     tier 'required_missing'; Apple age & gender under G-APPLE).
  for (const it of (queue.items || [])) {
    if (it.tier !== 'required_missing') continue;
    const sub = (it.artists || [])[0];
    const conn = connections.find((c) => c.lane === 'team' && c.service === it.service) || null;
    const lastDay = conn && conn.lastCapture ? conn.lastCapture.day : null;
    const unlock = it.unlocks && it.unlocks[0] ? it.unlocks[0] : null;
    const what = cs.kindList(it.kinds || []);
    const text = lastDay
      ? `${it.service} ${what} were skipped on the ${_fmtDay(lastDay, ref)} capture; ${unlock ? `${unlock.screen} › ${unlock.section}` : 'the screen'} is still from ${_fmtDay(sub && sub.lastSaved, ref)}.`
      : `${it.service} ${what} are still from ${_fmtDay(sub && sub.lastSaved, ref)}.`;
    lines.push({
      key: it.key,
      kind: 'skipped_step',
      platform: conn ? conn.platformKey : null,
      date: sub ? sub.lastSaved : null,
      text,
      skippedOnLast: sub ? sub.skippedOnLast || null : null,
      action: role === 'writer'
        ? { label: 'Start', route: 'connections', params: { capture: it.step }, writerOnly: true }
        : { label: 'How to capture', route: 'connections', params: { help: it.step }, writerOnly: false },
    });
  }
  // 3 · an account whose collector is current but whose follower count was not
  //     read inside the week (a stale collector's chip already says it).
  for (const s of judged) {
    if (s.family !== 'audience' || s.ev.readThisWeek) continue;
    const conn = _connFor(connections, s.meta.platform, s.meta.preferTeam);
    if (!conn || conn.grade !== 'current') continue;
    const lastDay = s.ev.c.new ? s.ev.c.new.date : null;
    lines.push({
      key: `not_read:${s.meta.platform}`,
      kind: 'not_captured',
      platform: s.acc.base,
      date: lastDay,
      text: `No ${_platformName(s.meta.platform)} ${s.meta.noun} reading${s.acc.handleText ? ` for ${s.acc.handleText}` : ''} this week${lastDay ? ` (last ${_fmtDay(lastDay, ref)})` : ''}.`,
      action: { label: 'Coverage map', route: 'connections', params: { section: 'map', platform: s.meta.platform }, writerOnly: true },
    });
  }
  return lines.slice(0, BRIEF_RULES.MISSING_CAP);
}

// ── coverage (§5.2; exceptions first) ───────────────────────────────────────

const GRADE_WORDS = Object.freeze({ current: 'Current', incomplete: 'Incomplete', missing: 'Missing', stopped: 'Stopped' });

function _coverage(connections, now) {
  const groups = new Map();
  for (const c of connections) {
    const key = `${c.lane}|${c.base || c.platformKey}|${c.grade}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  const chips = [];
  for (const list of groups.values()) {
    const c = list[0];
    const days = list.map((x) => (x.lane === 'team' && x.dataThrough ? x.dataThrough : (x.lastCollected ? x.lastCollected.day : null)))
      .filter(Boolean).sort();
    const day = days.length ? days[days.length - 1] : null;
    const through = !!(day && c.lane === 'team' && c.dataThrough);
    const dateText = !day ? null : (through ? `through ${cs.fmtDay(day, now)}` : cs.fmtDay(day, now));
    const ages = list.map((x) => x.ageDays).filter((a) => typeof a === 'number');
    const age = ages.length ? Math.min(...ages) : null;
    // DATE AND AGE AGREE (verifier round 2). The age is collector-status's
    // ageDays, counted from the newest CAPTURE. When the chip prints the
    // capture's day ("Jun 15"), the age is that day's: "102 days old". When it
    // prints a data-through date instead (a team capture: "through Sep 19"),
    // the age names what it counts: "captured 4 days ago" (Apple Music: data
    // through Sep 19, captured Sep 21), never "4 days old" beside Sep 19.
    const ageText = c.grade === 'current' || age == null ? null
      : (through ? `captured ${cs.ageWords(Math.max(0, age))}` : `${fmtCount(age)} ${age === 1 ? 'day' : 'days'} old`);
    const failed = list.some((x) => x.latestRun && /fail|error/i.test(String(x.latestRun.outcome || x.latestRun.status || '')));
    let mark = 'none';
    if (c.grade === 'incomplete') mark = 'dot';
    else if (c.grade === 'missing') mark = failed ? 'failed' : 'hollow';
    else if (c.grade === 'stopped') mark = 'stopped';
    chips.push({
      key: list.map((x) => x.key).join('+'),
      connections: list.map((x) => x.key),
      lane: c.lane,
      platform: c.base || c.platformKey,
      name: c.service || c.label || _platformName(c.platformKey),
      accounts: list.length,
      accountsText: list.length > 1 ? `${list.length} accounts` : null,
      date: day,
      dateText,
      grade: c.grade,
      gradeWord: GRADE_WORDS[c.grade] || null,
      ageDays: age,
      ageBasis: through ? 'captured' : 'date',
      ageText,
      mark,
      reason: c.gradeReason || null,
      // A required kind's staleness is said in What's missing, never twice.
      saidIn: (c.required && c.required.stale && c.required.stale.length) ? 'missing' : 'chip',
    });
  }
  const order = { missing: 0, incomplete: 1, stopped: 2, current: 3 };
  chips.sort((a, b) => (order[a.grade] - order[b.grade]) || String(a.name).localeCompare(String(b.name)));
  // Imports are one-off files, not sources that stay current: they keep their
  // chip in "Show all sources" but never count in the summary or its dates.
  const counted = chips.filter((c) => c.lane !== 'import');
  const current = counted.filter((c) => c.grade === 'current');
  const currentCount = current.reduce((n, c) => n + c.accounts, 0);
  const need = counted.filter((c) => c.grade === 'incomplete' || c.grade === 'missing').reduce((n, c) => n + c.accounts, 0);
  const stopped = counted.filter((c) => c.grade === 'stopped').reduce((n, c) => n + c.accounts, 0);
  const cDays = current.map((c) => c.date).filter(Boolean).sort();
  const through = cDays.length ? { from: cDays[0], to: cDays[cDays.length - 1] } : null;
  const throughText = through ? ` (through ${cs.fmtWindow(through.from, through.to, now)})` : '';
  const parts = [
    `${_plural(currentCount, 'source', 'sources')} current${throughText}`,
    need ? `${fmtCount(need)} need a capture` : null,
    stopped ? `${fmtCount(stopped)} stopped` : null,
  ].filter(Boolean);
  return {
    summary: { current: currentCount, needCapture: need, stopped, through, text: parts.join(' · ') },
    chips: chips.filter((c) => c.grade !== 'current'),
    all: chips,
    mapDoor: { label: 'Coverage map', route: 'connections', params: { section: 'map' }, writerOnly: true },
  };
}

// ── steady (§5.2: a list, every item names its metric) ──────────────────────

function _seriesLabel(s) {
  const pname = _platformName(s.meta.platform);
  if (s.family === 'audience') return `${pname} ${s.meta.noun}${s.acc.handleText ? ` (${s.acc.handleText})` : ''}`;
  if (s.family === 'gauge') return `${pname} ${s.meta.noun}`;
  if (s.family === 'streams') {
    const last = s.points.length ? s.points[s.points.length - 1] : null;
    const n = last && last.parts ? Object.keys(last.parts).length : 0;
    return `${pname} plays a week (${_plural(n, 'song', 'songs')})`;
  }
  return `${pname} plays of "${s.meta.song.title}"`;
}

// Rule W (§4.3) on a per-week rate: a base-to-new span over 8 days prints
// "over N days", and over 10 days is also marked "(gap)".
function _overText(c) {
  if (!c || !c.ok || !c.over) return '';
  return `, over ${c.days} days${c.gap ? ' (gap)' : ''}`;
}

// The sources that could not be read this week: collectors graded Missing,
// Stopped or Incomplete with no read inside the week. A collector graded
// overdue against today still READ the week when its newest collection falls
// inside it, or when a series it answers for (_connFor) was read this week.
// Imports are one-off files, never "unread". Named by the connection's own
// label so a stopped lane is not confused with a current one on the same
// platform ("Spotify top tracks" vs Spotify for Artists).
function _unchecked(connections, weekStart, answered) {
  const order = { missing: 0, stopped: 1, incomplete: 2 };
  const byName = new Map();
  for (const c of connections || []) {
    if (c.lane === 'import' || !(c.grade in order) || (answered && answered.has(c.key))) continue;
    const lastDay = (c.lastCollected && c.lastCollected.day) || c.dataThrough || null;
    if (lastDay && lastDay >= weekStart) continue;
    const name = c.label || c.service || _platformName(c.platformKey);
    if (!byName.has(name)) byName.set(name, { name, grade: c.grade, gradeWord: GRADE_WORDS[c.grade], platform: c.base || c.platformKey, lane: c.lane, connections: [] });
    byName.get(name).connections.push(c.key);
  }
  return Array.from(byName.values())
    .map((u) => ({ ...u, text: u.connections.length > 1 ? `${u.name} (${u.connections.length} accounts)` : u.name }))
    .sort((a, b) => (order[a.grade] - order[b.grade]) || a.name.localeCompare(b.name));
}

function _steady(judged, { artist, anchor, ref, cards, connections }) {
  const items = [];
  const noChange = [];
  const tooNew = [];
  const sustained = [];
  for (const s of judged) {
    // Songs surface only as news or, when their rate holds a level reached
    // earlier, in the sustained list (_playsStep).
    if (s.family === 'release' && !s.sustained) continue;
    if (!s.ev.readThisWeek) continue;
    const { c, u, judgement: jd } = s.ev;
    if (!c.ok) continue; // not comparable: said in What's missing
    if (jd.unusual && !s.sustained) continue; // a card or Also unusual
    // The reporting floor (ledger membership, applied consistently): small
    // social accounts are named in the ledger footer, not in Steady.
    if (s.family === 'audience' && Math.abs(c.new.value) < BRIEF_RULES.LEDGER_FLOOR_FOLLOWERS) continue;
    const label = _seriesLabel(s);
    const words = { platform: _stripKey(s.meta.platform), refYear: Number(ref.slice(0, 4)) };
    // A cumulative counter is read as its per-week rate (the lifetime total is
    // not this week's news); levels and gauges as their latest reading.
    const rate = s.ev.opts.kind === 'cumulative';
    const approx = (rate ? (c.rounded || c.days !== 7) : (c.rounded || c.new.step > 0)) ? `${APPROX}${THIN}` : '';
    const row = {
      key: s.key,
      label,
      metric: s.meta.kind,
      platform: _stripKey(s.meta.platform),
      value: rate ? c.perWeek : c.new.value,
      valueText: rate ? `${approx}${fmtCount(c.perWeek)} a week${_overText(c)}` : `${approx}${fmtCount(c.new.value)}`,
      asOf: c.new.date,
      change: W.changeText(c, { refYear: words.refYear, noun: s.family === 'audience' ? s.meta.noun : undefined }),
      passport: _passport({
        kind: s.meta.kind,
        noun: rate ? 'plays a week' : s.meta.noun,
        platform: _stripKey(s.meta.platform),
        accountKey: s.family === 'audience' ? s.meta.platform : null,
        ...(!rate && (s.family === 'audience' || s.meta.kind === 'monthly_listeners') ? { platformKey: s.meta.platform, accountId: artist.id, corrected: _cellCorrected(s.points, c.new.date) } : {}),
        handle: s.acc && s.acc.handle ? s.acc.handle : null,
        persona: s.acc && s.acc.persona ? s.acc.persona : null,
        artist: artist.name,
        scope: s.family === 'audience' ? 'account' : 'artist',
        n: rate ? c.perWeek : c.new.value,
        display: rate ? `${approx}${fmtCount(c.perWeek)} a week` : `${approx}${fmtCount(c.new.value)}`,
        period: rate
          ? { kind: 'window', label: 'between readings', from: c.base.date, to: c.new.date, days: c.days, recorded: true }
          : (s.family === 'gauge'
            ? (s.meta.windowRecorded
              ? { kind: 'window', label: `last ${s.meta.windowDays} days`, from: null, to: c.new.date, days: s.meta.windowDays, recorded: true }
              : { kind: 'window', label: null, from: null, to: c.new.date, days: null, recorded: false })
            : undefined),
        asOfBasis: rate || (s.family === 'gauge' && s.meta.windowRecorded) ? 'through' : 'moment',
        dataDate: c.new.date,
        capturedAt: c.new.at,
        exact: rate
          ? { mark: c.rounded ? 'rounded' : null, inferred: false, step: c.new.step || 0, sample: null, precisionRecorded: true }
          : _exactOf(c.new, s.meta.platform, s.family === 'audience' ? c.new.source : null),
        compare: _compareBlock(s.points, s.ev.opts, fmtCompare(c.base.date, c.new.date, ref)),
      }),
    };
    if (s.sustained) {
      // "Spotify plays of "Pantomime": ≈ 567 a week · usual ≈ +45 · week to
      // Sep 12: ≈ 523 a week": a level held, named with the week before.
      const p = s.step.prev;
      const pApprox = p.rounded || p.days !== 7 ? `${APPROX}${THIN}` : '';
      const prevText = `${p.days > U.USUAL_RULES.OVER_DAYS ? `${p.days} days` : 'week'} to ${_fmtDay(p.to, ref)}: ${pApprox}${fmtCount(p.perWeek)} a week`;
      sustained.push({
        ...row,
        usual: u.median,
        usualText: W.usualValueText(u),
        higher: s.step.higher,
        prev: p,
        text: `${label}: ${row.valueText} · usual ${APPROX}${THIN}${W.usualValueText(u)} · ${prevText}`,
      });
      continue;
    }
    if (!u.ok) {
      tooNew.push({ ...row, k: u.k, need: u.need, text: `${label} (${u.k} of ${u.need})` });
      continue;
    }
    if (c.change === 0 || c.withinRounding) {
      noChange.push({ ...row, text: label });
      continue;
    }
    const usualText = W.usualValueText(u);
    items.push({
      ...row,
      usual: u.median,
      usualText,
      ladder: W.ladderPhrase(c, u, jd, words),
      text: u.allWithinStep
        ? `${label}: ${row.valueText} · ${W.usualSentence(u, { ...words, range: false })}`
        : `${label}: ${row.valueText} · usual ${APPROX}${THIN}${usualText}`,
    });
  }
  const quiet = cards.length === 0;
  // §5.2: "No unusual changes…" only when every source was read; otherwise
  // the quiet card names what could not be checked. The same caveat
  // qualifies the Steady list when there are cards.
  const answered = new Set();
  for (const s of judged) {
    if (!s.ev.readThisWeek) continue;
    const conn = _connFor(connections, s.meta.platform, s.meta.preferTeam);
    if (conn) answered.add(conn.key);
  }
  const unchecked = _unchecked(connections, cs.addDays(anchor.day, -(BRIEF_RULES.WEEK_DAYS - 1)), answered);
  const caveat = unchecked.length
    ? { sources: unchecked.map((u) => u.text), text: `Couldn't check ${_join(unchecked.map((u) => u.text))}; the rest looks usual.` }
    : null;
  return {
    headline: quiet ? 'Steady week' : null,
    quiet: quiet
      ? {
        text: caveat ? caveat.text : `No unusual changes for ${artist.name} in the week ending ${_fmtDay(anchor.day, ref)}.`,
        allRead: !caveat,
        unchecked: caveat ? caveat.sources : [],
      }
      : null,
    unchecked,
    caveat,
    items,
    noMeasurableChange: noChange,
    noMeasurableChangeText: noChange.length ? `No measurable change: ${noChange.map((x) => x.label).join(', ')}.` : null,
    tooNew,
    tooNewText: tooNew.length ? `Too new to judge: ${tooNew.map((x) => x.text).join(', ')}.` : null,
    // Plays whose rate moved before this week and held (never a card).
    sustained,
    sustainedText: _sustainedText(sustained),
  };
}

function _sustainedText(list) {
  const up = list.filter((x) => x.higher).map((x) => x.label);
  const down = list.filter((x) => !x.higher).map((x) => x.label);
  const parts = [];
  if (up.length) parts.push(`Still higher than a usual week, as the week before: ${_join(up)}.`);
  if (down.length) parts.push(`Still lower than a usual week, as the week before: ${_join(down)}.`);
  return parts.length ? parts.join(' ') : null;
}

// ── posted this week ────────────────────────────────────────────────────────

function _postedThisWeek(results, postById, { anchor, ref, weekStart, accounts, artistName }) {
  const inWeek = results.filter((r) => r.publish && r.publish.day >= weekStart && r.publish.day <= anchor.day)
    .sort((a, b) => (a.publish.day < b.publish.day ? -1 : a.publish.day > b.publish.day ? 1 : Number(a.postId) - Number(b.postId)));
  if (!inWeek.length) {
    return { count: 0, uploads: 0, noun: 'posts', items: [], text: `No posts in the week ending ${_fmtDay(anchor.day, ref)}.`, door: null };
  }
  // One item per creative (Content's grouping), headed by its lead upload
  // (post-performance groupPerformance: the largest single-platform figure).
  // The other uploads are named, never added.
  const upload = (r) => {
    const acc = accounts.find((a) => a.platformKey === r.platform) || null;
    const f = r.figure;
    return {
      postId: r.postId,
      platform: r.basePlatform,
      accountKey: r.platform,
      account: acc && acc.handleText ? acc.handleText : null,
      typeWord: r.typeWord,
      day: r.publish.day,
      dayOnly: r.publish.precision !== 'exact',
      precision: r.publish.precision,
      // Compact list form: "~Sep 16" when the day was estimated (§4.2).
      dayText: _pubDayText(r.publish, ref, false),
      figure: _postFigure(r),
      absent: f ? null : { reason: 'not_captured_yet' },
      passport: _postPassport(r, postById.get(Number(r.postId)), { artist: { name: artistName } }, acc),
    };
  };
  const items = _creatives(inWeek, postById).map((cr) => {
    const lead = cr.group.lead || cr.results[0];
    const rest = cr.results.filter((x) => x !== lead);
    const f = _postFigure(lead);
    const others = Array.from(new Set(rest.map((x) => _platformName(x.basePlatform))));
    const figText = f
      ? `${fmtCount(f.value)} ${f.noun} as of ${_fmtDay(f.date, ref)}${f.note ? `; ${f.note}` : ''}`
      : 'no figure captured yet';
    return {
      ...upload(lead),
      creativeKey: cr.key,
      uploads: cr.results.map(upload),
      alsoOn: others,
      text: `${_cap(lead.typeWord || 'post')} ${_pubDayText(lead.publish, ref, false)} on ${_platformName(lead.basePlatform)} (${figText})${others.length ? `, also on ${_join(others)}` : ''}`,
    };
  });
  const shown = items.slice(0, BRIEF_RULES.POSTED_LIST).map((x) => x.text);
  const more = items.length - shown.length;
  const head = items.length === inWeek.length
    ? _plural(items.length, 'post', 'posts')
    : `${_plural(items.length, 'post', 'posts')} (${_plural(inWeek.length, 'upload', 'uploads')})`;
  return {
    count: items.length,
    uploads: inWeek.length,
    noun: items.length === 1 ? 'post' : 'posts',
    items,
    text: `${head}: ${shown.join(' · ')}${more > 0 ? ` · +${more} more` : ''}`,
    door: { route: 'content', params: { from: weekStart, to: anchor.day }, label: 'Open these posts in Content' },
  };
}

// ── ledger (§5.2 Roster ledger, this artist's group; fixed order) ───────────

function _spark(points, ev, weeks) {
  const { list } = U.prepareReadings(points, ev.opts);
  const end = ev.c.new ? ev.c.new.date : null;
  if (!end) return [];
  const out = [];
  for (let k = weeks - 1; k >= 0; k -= 1) {
    const to = cs.addDays(end, -7 * k);
    const from = cs.addDays(to, -6);
    let pick = null;
    for (const r of list) if (r.date >= from && r.date <= to) pick = r;
    out.push({ weekEnding: to, date: pick ? pick.date : null, value: pick ? pick.value : null });
  }
  return out;
}

function _ledgerRow(s, ctx, o) {
  const { c, u } = s.ev;
  const conn = _connFor(ctx.connections, s.meta.platform, s.meta.preferTeam);
  const ref = ctx.ref;
  const words = { refYear: Number(ref.slice(0, 4)), noun: s.family === 'audience' ? s.meta.noun : undefined };
  const base = {
    key: o.key,
    label: o.label,
    platform: _stripKey(s.meta.platform),
    accountKey: s.family === 'audience' ? s.meta.platform : null,
    persona: s.acc && s.acc.persona ? s.acc.persona : null,
    primary: s.acc ? s.acc.primary !== false : true,
    unusual: !!s.ev.judgement.unusual && !s.sustained,
    sustained: !!s.sustained,
    asOf: c.new ? c.new.date : null,
    asOfText: c.new ? _fmtDay(c.new.date, ref) : null,
    readThisWeek: s.ev.readThisWeek,
  };
  if (o.rate) {
    // Delta rows print a per-week RATE; the raw hop is never printed as a change.
    const rate = c.ok ? c.perWeek : null;
    const prev = u.hops && u.hops.length ? u.hops[0] : null;
    const approx = c.ok && (c.rounded || c.days !== 7) ? `${APPROX}${THIN}` : '';
    // Rule W: "≈ 1,266 a week, over 10 days" (Delia Marsh's YouTube Music,
    // Sep 14 → Sep 24); "(gap)" past 10 days.
    const latestText = rate == null ? null : `${approx}${fmtCount(rate)} a week${_overText(c)}`;
    const prevApprox = prev && (prev.rounded || prev.days !== 7) ? `${APPROX}${THIN}` : '';
    // The prior hop names its own span when it was longer than 8 days.
    const prevSpan = prev && prev.days > U.USUAL_RULES.OVER_DAYS
      ? `over ${prev.days} days to ${_fmtDay(prev.to, ref)}${prev.days > U.USUAL_RULES.GAP_DAYS ? ' (gap)' : ''}`
      : (prev ? `week to ${_fmtDay(prev.to, ref)}` : null);
    const vsText = prev && c.ok && prev.to === c.base.date
      ? `vs ${prevApprox}${fmtCount(prev.perWeek)} a week, ${prevSpan}`
      : (c.ok ? null : W.changeText(c, words));
    return {
      ...base,
      kind: 'rate',
      latest: rate,
      latestText,
      vs: prev && c.ok && prev.to === c.base.date ? { perWeek: prev.perWeek, from: prev.from, to: prev.to } : null,
      vsText,
      own: o.own || null,
      spark: (u.hops || []).slice().reverse().map((h) => ({ from: h.from, to: h.to, perWeek: h.perWeek }))
        .concat(c.ok ? [{ from: c.base.date, to: c.new.date, perWeek: c.perWeek }] : []),
      passport: _passport({
        kind: s.meta.kind, noun: o.noun || 'plays a week', platform: _stripKey(s.meta.platform), artist: ctx.artist.name,
        scope: 'artist', n: rate, display: latestText,
        period: c.ok ? { kind: 'window', label: 'between readings', from: c.base.date, to: c.new.date, days: c.days, recorded: true } : undefined,
        asOfBasis: 'through', dataDate: c.new ? c.new.date : null, capturedAt: c.new ? c.new.at : null,
        grade: _grade(conn), expectedDays: conn ? conn.expectedDays : null,
        exact: { mark: c.rounded ? 'rounded' : null, inferred: false, step: c.new ? c.new.step : 0, sample: null, precisionRecorded: true },
        compare: _compareBlock(s.points, s.ev.opts, c.ok ? fmtCompare(c.base.date, c.new.date, ref) : null),
        collector: _collector(conn),
        absent: rate == null ? { reason: 'too_little_history', detail: null } : null,
      }),
    };
  }
  const rolling = s.ev.opts.kind === 'rolling';
  const approx = c.new && c.new.step > 0 ? `${APPROX}${THIN}` : '';
  return {
    ...base,
    kind: rolling ? 'gauge' : 'level',
    latest: c.new ? c.new.value : null,
    latestText: c.new ? `${approx}${fmtCount(c.new.value)}` : null,
    vs: c.ok ? { value: c.base.value, date: c.base.date, change: c.change } : null,
    // Rolling rows stay neutral: "vs 2,196 · Sep 12", no signed change.
    vsText: rolling
      ? (c.ok ? `vs ${fmtCount(c.base.value)} · ${_fmtDay(c.base.date, ref)}` : W.changeText(c, words))
      : W.changeText(c, words),
    spark: _spark(s.points, s.ev, BRIEF_RULES.SPARK_WEEKS),
    passport: _passport({
      kind: s.meta.kind, noun: s.meta.noun, platform: _stripKey(s.meta.platform),
      accountKey: s.family === 'audience' ? s.meta.platform : null,
      ...(s.family === 'audience' || s.meta.kind === 'monthly_listeners' ? { platformKey: s.meta.platform, accountId: ctx.artist.id, corrected: !!(c.new && _cellCorrected(s.points, c.new.date)) } : {}),
      handle: s.acc && s.acc.handle ? s.acc.handle : null, persona: s.acc && s.acc.persona ? s.acc.persona : null,
      artist: ctx.artist.name, scope: s.family === 'audience' ? 'account' : 'artist',
      n: c.new ? c.new.value : null, display: c.new ? `${approx}${fmtCount(c.new.value)}` : null,
      period: rolling
        ? (s.meta.windowRecorded
          ? { kind: 'window', label: `last ${s.meta.windowDays} days`, from: null, to: c.new ? c.new.date : null, days: s.meta.windowDays, recorded: true }
          : { kind: 'window', label: null, from: null, to: c.new ? c.new.date : null, days: null, recorded: false })
        : undefined,
      asOfBasis: rolling && s.meta.windowRecorded ? 'through' : 'moment',
      dataDate: c.new ? c.new.date : null, capturedAt: c.new ? c.new.at : null,
      grade: _grade(conn), expectedDays: conn ? conn.expectedDays : null,
      exact: _exactOf(c.new, s.meta.platform, s.family === 'audience' ? (c.new ? c.new.source : null) : null),
      compare: _compareBlock(s.points, s.ev.opts, c.ok ? fmtCompare(c.base.date, c.new.date, ref) : null),
      collector: _collector(conn),
    }),
  };
}

function _ledger(judged, ctx) {
  const rows = [];
  const find = (key) => judged.find((s) => s.key === key);
  const ml = find('gauge:spotify_ml');
  if (ml) rows.push(_ledgerRow(ml, ctx, { key: 'spotify_ml', label: 'Spotify monthly listeners' }));
  const sf = judged.find((s) => s.family === 'audience' && s.acc.base === 'spotify');
  if (sf) rows.push(_ledgerRow(sf, ctx, { key: 'spotify_followers', label: 'Spotify followers' }));
  // Streams: CUMULATIVE first (numbers-17 U5b). One combined row, then one per
  // service, each over its own window; Spotify's own 7-day figure follows as a
  // named cross-check and is never the headline or part of any sum.
  rows.push(..._cumulativeRows(ctx.weekly, ctx));
  const sp = find('streams:spotify');
  if (sp) {
    const n = sp.points.length ? Object.keys(sp.points[sp.points.length - 1].parts || {}).length : 0;
    const spw = ctx.weekly ? WS.platformWeek(ctx.weekly, 'spotify') : null;
    const own = (sp.ev.c.new
      ? _ownWeek(sp.points, sp.ev.c, { platform: 'spotify', ref: ctx.ref, artist: ctx.artist, conn: _connFor(ctx.connections, 'spotify', true) })
      : null) || _ownFromWeek(spw, ctx);
    if (own) {
      rows.push({
        key: 'spotify_own_7d_check',
        kind: 'crosscheck',
        label: `Spotify's own 7-day figure, cross-check (${_plural(n, 'song', 'songs')})`,
        platform: 'spotify',
        latest: own.value,
        latestText: fmtCount(own.value),
        asOf: own.date,
        asOfText: _fmtDay(own.date, ctx.ref),
        vsText: own.sourceText,
        note: 'Cross-check only: the streams figures above are cumulative and are not built from this number.',
        own,
        ourGain: spw && spw.gain != null ? { value: spw.gain, spanDays: spw.spanDays, spanMinDays: spw.spanMinDays, spanMaxDays: spw.spanMaxDays, text: `${fmtSigned(spw.gain)} ${_streamsNoun(spw.gain)} over ${_spanWords(spw)}` } : null,
        passport: own.passport,
      });
    }
  }
  const ap = find('gauge:apple_plays_28d');
  if (ap) rows.push(_ledgerRow(ap, ctx, { key: 'apple_plays_28d', label: 'Apple Music plays, last 28 days' }));
  const ytm = find('streams:youtubemusic');
  // One YouTube Music week number: when the cumulative row exists it carries the
  // gain (and per-7-day rate) over the service's own window, so the older
  // artist-wide-hop rate row is not shown beside it.
  if (ytm && !rows.some((r) => r.key === 'cumulative:youtubemusic')) {
    const n = ytm.points.length ? Object.keys(ytm.points[ytm.points.length - 1].parts || {}).length : 0;
    rows.push(_ledgerRow(ytm, ctx, { key: 'youtubemusic_plays_week', label: `YouTube Music plays a week (${_plural(n, 'song', 'songs')})`, rate: true }));
  }
  // Releases in their first 8 weeks: cumulative, all services, Spotify's own
  // 7-day figure riding along as a named cross-check.
  if (ctx.cum) {
    const seen = new Set();
    const consider = (id, title, releaseDate) => {
      if (seen.has(id)) return;
      const rd = releaseDate ? String(releaseDate).slice(0, 10) : null;
      if (!rd || rd > ctx.anchor.day) return;
      const age = cs.dayDiff(rd, ctx.anchor.day);
      if (age == null || age > BRIEF_RULES.RELEASE_NEW_WEEKS * 7) return;
      if (!ctx.cum.lanesByRelease.has(id)) return;
      seen.add(id);
      rows.push(_releaseCumulativeRow({ releaseId: id, title }, ctx));
    };
    const sps = ctx.streams.spotify;
    if (sps) for (const song of sps.songs) consider(song.releaseId, song.title, song.releaseDate);
    // Releases with readings on other services only (no Spotify reading yet).
    if (ctx.db && ctx.accountId != null) {
      const others = _all(ctx.db, `SELECT id, title, release_date FROM releases WHERE account_id = ? ORDER BY release_date DESC, id`, ctx.accountId);
      for (const r of others) consider(r.id, r.title, r.release_date);
    }
  }
  // Social accounts grouped by platform, primary persona first; ≥ the floor.
  const small = [];
  for (const base of SOCIAL_ORDER) {
    const list = judged.filter((s) => s.family === 'audience' && s.acc.base === base)
      .sort((a, b) => (Number(b.acc.primary) - Number(a.acc.primary)) || a.acc.platformKey.localeCompare(b.acc.platformKey));
    for (const s of list) {
      const lvl = s.ev.c.new ? s.ev.c.new.value : null;
      const label = `${_platformName(base)} ${s.meta.noun}${s.acc.handleText ? ` · ${s.acc.handleText}` : ''}`;
      if (lvl == null || Math.abs(lvl) < BRIEF_RULES.LEDGER_FLOOR_FOLLOWERS) {
        small.push({ platformKey: s.acc.platformKey, label, latest: lvl });
        continue;
      }
      rows.push(_ledgerRow(s, ctx, { key: `social:${s.acc.platformKey}`, label }));
    }
  }
  if (small.length) {
    rows.push({
      key: 'footer:small',
      kind: 'footer',
      label: null,
      small,
      text: `Accounts under ${fmtCount(BRIEF_RULES.LEDGER_FLOOR_FOLLOWERS)} followers or subscribers are left out: ${small.map((x) => x.label).join(', ')}.`,
    });
  }
  return rows;
}

// ── needs you ───────────────────────────────────────────────────────────────

function _needsYou(db, { accountId, artist, now, connections, queue, coverage, missing, role }) {
  // 1 · capture next.
  // THE COUNT (orchestrator ruling, verifier round 2). The masthead's "N
  // captures to do" and a reader's "waiting on N team captures" count EVERY
  // capture-queue item: the same total the Connections queue header shows.
  // Only the writer's Capture next LIST leaves out the items Coverage already
  // raised (a skipped step in What's missing, or a stale team source's chip),
  // so each fact is said once; a reader's sentence names every item.
  // Coverage's "N need a capture" counts SOURCES graded Incomplete or Missing,
  // not captures: one source can owe several captures (Delia Marsh's Apple
  // Music: age & gender and song geography) and a Current source can still
  // owe one (Elias Thorne's Pandora track sources). They reconcile as
  //   queue total = raised in Coverage + listed in Capture next + beyond its cap
  // (Elias Thorne: 4 = 3 (Apple age & gender, SubmitHub, Daily Playlists) + 1
  // (Pandora) + 0), exposed as needsYou.captureSplit.
  const raisedKeys = new Set(missing.map((m) => m.key));
  const flaggedServices = new Set(coverage.chips.filter((c) => c.lane === 'team').map((c) => c.platform));
  const next = [];
  const all = [];
  let raised = 0;
  let beyondCap = 0;
  for (const it of (queue.items || [])) {
    const sub = (it.artists || []).find((a) => a.accountId === accountId) || (it.artists || [])[0] || null;
    all.push({ key: it.key, tier: it.tier, service: it.service, reason: it.reason, status: sub ? sub.status : null });
    const svc = String(it.key).split(':')[1];
    if (raisedKeys.has(it.key) || ((/^(account|pitching|window):/.test(it.key)) && flaggedServices.has(svc))) {
      raised += 1;
      continue;
    }
    if (next.length >= BRIEF_RULES.CAPTURE_NEXT_CAP) { beyondCap += 1; continue; }
    next.push({
      key: it.key,
      tier: it.tier,
      service: it.service,
      gesture: it.gesture,
      where: it.where,
      reason: it.reason,
      status: sub ? sub.status : null,
      deadline: it.deadline || null,
      unlocks: it.unlocks || [],
      action: role === 'writer' ? { label: 'Start', route: 'connections', params: { capture: it.step }, writerOnly: true } : null,
    });
  }
  const svcNames = Array.from(new Set(all.map((n) => n.service)));
  const captureNextReader = all.length
    ? `Waiting on ${_plural(all.length, 'team capture', 'team captures')}: ${_join(svcNames)}.`
    : null;

  // 2 · pitches waiting.
  const flags = (queue.flags || []).filter((f) => f.code === 'pitch_misfiled' && f.accountId === accountId);
  const misfiled = new Set(flags.map((f) => f.service));
  // D5 (2026-09-25 optimize-16 w2pre): read every status, fold Daily
  // Playlists re-capture twins (accepted > rejected > pending), THEN keep the
  // pitches still pending — a pending twin of a decided pitch is not waiting.
  const pending = uniquePitchRows(_allFirst(db, [
    `SELECT id, platform_key, curator_name, playlist_name, track_title, status, date_pitched, date_resolved, release_id, payload_json, feedback
       FROM pitch_submissions WHERE account_id = ? ORDER BY date_pitched, id`,
    `SELECT id, platform_key, curator_name, playlist_name, track_title, status, date_pitched, date_resolved
       FROM pitch_submissions WHERE account_id = ? ORDER BY date_pitched, id`,
    `SELECT id, platform_key, track_title, status, date_pitched
       FROM pitch_submissions WHERE account_id = ? ORDER BY date_pitched, id`,
  ], accountId))
    .filter((r) => r.status === 'pending')
    .filter((r) => !misfiled.has(r.platform_key));
  const bands = PENDING_BANDS.map((b) => ({ key: b.key, label: b.label, count: 0, titles: [], more: 0, services: new Set() }));
  const unknown = { key: 'date_unknown', label: 'Date unknown', count: 0, titles: [], more: 0, services: new Set(), why: null };
  // A pitch dated after today has a date: it is its own band, never
  // "Date unknown" and never given the undated services' reason.
  const future = { key: 'date_future', label: 'Dated after today', count: 0, titles: [], more: 0, services: new Set() };
  for (const r of pending) {
    const iso = parsePitchDate(r.date_pitched);
    const age = iso ? cs.dayDiff(iso, now) : null;
    let band = unknown;
    if (age != null && age < 0) band = future;
    else if (age != null) band = bands.find((b) => { const d = PENDING_BANDS.find((x) => x.key === b.key); return age >= d.min && age <= d.max; }) || unknown;
    band.count += 1;
    band.services.add(r.platform_key);
    const t = r.track_title ? String(r.track_title).trim() : null;
    if (t && !band.titles.includes(t)) band.titles.push(t);
  }
  const shape = (b) => {
    const titles = b.titles.slice(0, BRIEF_RULES.PITCH_TITLES);
    const more = b.titles.length - titles.length;
    const why = b.key === 'date_unknown'
      ? Array.from(b.services).map((s) => UNDATED_WHY[s]).filter(Boolean).join('; ') || null
      : null;
    return {
      key: b.key,
      label: b.key === 'date_unknown' && why ? `Date unknown (${why})` : b.label,
      count: b.count,
      titles,
      moreTitles: more,
      text: `${fmtCount(b.count)} · ${titles.map((x) => `"${x}"`).join(', ')}${more > 0 ? ` +${more}` : ''}`,
    };
  };
  const bandList = bands.filter((b) => b.count).map(shape);
  if (future.count) bandList.push(shape(future));
  if (unknown.count) bandList.push(shape(unknown));
  const checked = connections.filter((c) => c.pitching && !misfiled.has(c.platformKey) && c.lastCollected)
    .map((c) => `${PITCH_SERVICE_NAMES[c.platformKey] || c.service} ${cs.fmtDay(c.lastCollected.day, now)}`);
  const pitchesWaiting = {
    total: pending.length,
    bands: bandList,
    basis: pending.length
      ? `Statuses last checked: ${checked.join(' · ') || 'never'} · ages from the pitch date to ${cs.fmtDay(now, now)}`
      : null,
    passport: _passport({
      kind: 'count', noun: 'pitches waiting', artist: artist.name, scope: 'artist', n: pending.length,
      display: fmtCount(pending.length), dataDate: now, asOfBasis: 'moment',
    }),
  };

  // 3 · results you haven't seen: real decisions only (a status that changed
  //     from pending while the app watched), never the history import.
  // D5: one decision per re-capture twin pair (dedupePitchEvents keeps the
  // earliest sighting; seen/acknowledged when ANY twin was).
  const events = dedupePitchEvents(_allFirst(db, [
    `SELECT id, platform_key, curator_name, track_title, playlist_name, old_status, new_status, occurred_at, seen, acknowledged_at
       FROM pitch_status_events WHERE account_id = ? ORDER BY occurred_at DESC, id DESC`,
    `SELECT id, platform_key, track_title, playlist_name, old_status, new_status, occurred_at, seen, acknowledged_at
       FROM pitch_status_events WHERE account_id = ? ORDER BY occurred_at DESC, id DESC`,
  ], accountId)).events
    .filter((e) => !misfiled.has(e.platform_key));
  const unseenRows = events.filter((e) => !e.seen && !e.acknowledged_at);
  const real = unseenRows.filter((e) => e.old_status && e.old_status !== e.new_status && DECIDED.has(String(e.new_status).toLowerCase()));
  const imported = unseenRows.filter((e) => !e.old_status);
  const unseen = real.map((e) => {
    const day = _day(String(e.occurred_at));
    const status = String(e.new_status).toLowerCase();
    return {
      id: e.id,
      twinIds: e.twinIds,
      service: PITCH_SERVICE_NAMES[e.platform_key] || e.platform_key,
      track: e.track_title || null,
      playlist: e.playlist_name || null,
      status,
      recorded: day,
      text: `${e.track_title ? `"${e.track_title}"` : 'A song'} ${status} on ${e.playlist_name || 'a playlist'} (recorded ${cs.fmtDay(day, now)}, not yet reviewed)`,
    };
  });
  const anomalies = flags.map((f) => {
    // D5: count real submissions, not re-capture twin rows.
    const cnt = uniquePitchRows(_allFirst(db, [
      'SELECT id, platform_key, curator_name, playlist_name, track_title, status, date_pitched, date_resolved, release_id, payload_json, feedback FROM pitch_submissions WHERE account_id = ? AND platform_key = ?',
      'SELECT id, platform_key, curator_name, playlist_name, track_title, status, date_pitched FROM pitch_submissions WHERE account_id = ? AND platform_key = ?',
      'SELECT id, platform_key FROM pitch_submissions WHERE account_id = ? AND platform_key = ?',
    ], accountId, f.service)).length;
    const n = cnt > 0 ? cnt : null;
    const owners = (f.ownerAccountIds || []).map((id) => _get(db, 'SELECT name FROM accounts WHERE id = ?', id))
      .filter(Boolean).map((r) => r.name);
    const tracks = Array.isArray(f.tracks) ? f.tracks.map((t) => (typeof t === 'string' ? t : (t && (t.title || t.track)) || null)).filter(Boolean) : [];
    return {
      code: f.code,
      service: PITCH_SERVICE_NAMES[f.service] || f.service,
      glyph: 'caution',
      count: n,
      text: `${n != null ? `${fmtCount(n)} ` : ''}${PITCH_SERVICE_NAMES[f.service] || f.service} ${n === 1 ? 'submission' : 'submissions'} under ${artist.name} name ${_join(owners.map((o) => `${o}'s`)) || "another artist's"} ${tracks.length ? _join(tracks.map((t) => `"${t}"`)) : 'song'}`,
      detail: f.line || null,
      action: { label: 'Review', route: 'music', params: { section: 'pitching', service: f.service }, writerOnly: true },
    };
  });

  // 4 · goals off pace (active goals only; the goals model decides pace).
  const goalRows = _all(db, "SELECT * FROM goals WHERE account_id = ? AND status = 'active' ORDER BY created_at DESC", accountId);
  const goalsOffPace = [];
  for (const r of goalRows) {
    let g = null;
    try {
      g = computeGoalProgress(db, {
        id: r.id, accountId: r.account_id, type: r.type, title: r.title, target: r.target,
        windowUnit: r.window_unit, windowAnchor: r.window_anchor, marker: r.marker || '',
        platform: r.platform || '', metricKey: r.metric_key || '', baselineValue: r.baseline_value,
        baselineAt: r.baseline_at, status: r.status, createdAt: r.created_at, archivedAt: r.archived_at,
      }, { today: _day(now) || String(now).slice(0, 10) });
    } catch (_) { g = null; }
    if (g && g.status === 'behind') {
      const win = g.windowStart && g.windowEnd ? cs.fmtWindow(g.windowStart, g.windowEnd, now) : null;
      goalsOffPace.push({
        id: r.id, title: r.title, status: g.status, progress: g,
        text: `${r.title}: ${g.matched == null ? 'no data' : `${g.matchedApprox === true ? `${APPROX}${THIN}` : ''}${fmtCount(g.matched)} of ${fmtCount(g.target)}`}${win ? ` (${win})` : ''}, behind pace`,
        door: { route: 'goals', params: { goalId: r.id }, label: 'Open the goal' },
      });
    }
  }

  // 5 · open tasks (journal kind 'task', migration 058; absent before it).
  const tasks = _openTasks(db, accountId);
  const openTasks = tasks.list;

  return {
    captureNext: role === 'writer' ? next : [],
    // The writer's list before the role filter (kept for callers of 1.9).
    captureNextAll: next,
    // Every capture-queue item, and how the total splits (see THE COUNT).
    captureAll: all,
    captureTotal: all.length,
    captureSplit: { total: all.length, raisedAbove: raised, listed: next.length, beyondCap },
    captureNextMore: beyondCap,
    captureNextReader,
    pitchesWaiting,
    results: {
      unseen,
      unseenCount: unseen.length,
      head: unseen.length ? `Results you haven't seen · ${fmtCount(unseen.length)}` : null,
      olderImported: imported.length
        ? { count: imported.length, text: `${_plural(imported.length, 'older result', 'older results')} came in with the history import` }
        : null,
      anomalies,
    },
    goalsOffPace,
    openTasks,
    tasksAvailable: tasks.available,
    emptyFooter: !goalsOffPace.length && !openTasks.length ? 'No goals or open tasks' : null,
  };
}

function _hasColumn(db, table, col) {
  return _all(db, `PRAGMA table_info(${table})`).some((c) => c.name === col);
}

function _openTasks(db, accountId) {
  if (!_hasColumn(db, 'journal_notes', 'kind')) return { available: false, list: [] };
  const rows = _all(db, `SELECT id, body, due, scope_type, scope_ref, created_at FROM journal_notes
                          WHERE account_id = ? AND deleted_at IS NULL AND kind = 'task' AND done_at IS NULL
                          ORDER BY CASE WHEN due IS NULL THEN 1 ELSE 0 END, due, created_at`, accountId);
  return {
    available: true,
    list: rows.map((r) => ({ id: r.id, text: _clip(r.body, 120), due: r.due || null, scopeType: r.scope_type, scopeRef: r.scope_ref })),
  };
}

// ── notes & goals ───────────────────────────────────────────────────────────

function _notesGoals(db, accountId, now) {
  const hasKind = _hasColumn(db, 'journal_notes', 'kind');
  const pinned = _all(db, `SELECT id, body, scope_type, scope_ref, updated_at FROM journal_notes
                            WHERE account_id = ? AND deleted_at IS NULL AND pinned = 1
                            ${hasKind ? "AND kind = 'note'" : ''}
                            ORDER BY updated_at DESC, id DESC LIMIT ?`, accountId, BRIEF_RULES.PINNED_NOTES_CAP)
    .map((r) => ({ id: r.id, text: _clip(r.body, 160), scopeType: r.scope_type, scopeRef: r.scope_ref, updated: _day(String(r.updated_at || '')) }));
  const goals = [];
  for (const r of _all(db, "SELECT * FROM goals WHERE account_id = ? AND status = 'active' ORDER BY created_at DESC", accountId)) {
    let g = null;
    try {
      g = computeGoalProgress(db, {
        id: r.id, accountId: r.account_id, type: r.type, title: r.title, target: r.target,
        windowUnit: r.window_unit, windowAnchor: r.window_anchor, marker: r.marker || '',
        platform: r.platform || '', metricKey: r.metric_key || '', baselineValue: r.baseline_value,
        baselineAt: r.baseline_at, status: r.status, createdAt: r.created_at, archivedAt: r.archived_at,
      }, { today: _day(now) || String(now).slice(0, 10) });
    } catch (_) { g = null; }
    if (g) goals.push(g);
  }
  const tasks = _openTasks(db, accountId);
  return {
    pinnedNotes: pinned,
    goals,
    openTasksCount: tasks.list.length,
    tasksAvailable: tasks.available,
    doors: [
      { key: 'note', label: '+ Note', route: 'journal', params: { kind: 'note' } },
      { key: 'task', label: '+ Task', route: 'journal', params: { kind: 'task' } },
      { key: 'goal', label: '+ Goal', route: 'goals', params: {} },
      { key: 'pin', label: '+ Pin', route: 'today', params: { pin: true } },
    ],
    empty: !pinned.length && !goals.length && !tasks.list.length,
  };
}

module.exports = {
  BRIEF_RULES,
  loadWeeklyBrief,
  // Content's creative grouping (mirror; parity-tested against the renderer)
  creativeKey,
  normCaption,
  // exposed for tests and for the renderer twin's parity checks
  fmtPct,
  fmtSigned,
  fmtCount,
  fmtCompare,
  // The audience series whose readings are display-rounded (the menu bar
  // marks the same readings "≈"; 2026-09-27 W2 integration, u211).
  AUDIENCE_ROUNDING,
  // 1.9 Plan F task 8: the brief's series, one at a time (what-else-read-model).
  seriesPoints,
  STREAM_SERVICES,
};
