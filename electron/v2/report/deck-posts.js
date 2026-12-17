'use strict';

// electron/v2/report/deck-posts.js — the SOCIAL POSTS part of the weekly deck
// in the team's meeting order (docs/v5-redesign/DECK-MEETING-ORDER-17.md,
// items 6, 7 and 8). Read side only: nothing here collects, writes or widens
// any capture.
//
//   build(db, doc, brief, ctx) → [posts-recent, post-history, post-comments]
//
// Each entry is a slide object of plain fields or `{ skip, title }` (deck.js
// lists a skip on Sources). The renderer (present/slides/posts.js) computes
// nothing: every figure, delta, date and line position below is written here.
//
//   posts-recent   up to 6 newest posts published in the window, any platform.
//                  Per post: cover URL (freshened through the same
//                  `_freshenCoverRows` Content uses), caption excerpt, views /
//                  likes / comments from the latest capture and the change since
//                  the capture before it.
//   post-history   up to 3 posts with at least 2 captured days. Per metric
//                  (views, likes): the current value, "was X on <day>", and a
//                  line across the capture days. Gaps over 10 days break the
//                  line (never joined across).
//   post-comments  the 3 most-liked captured comments on the window's posts,
//                  each with its post's cover. Skipped when no comment has
//                  likes. (The comment-intel read model has no theme list, so
//                  none is invented here.)
//
// Honesty rules kept from the Content screens: a view count goes through
// `measuredViews` (a platform with no impression metric shows no views, a 0 on
// a lifetime counter is a failed read, not a fact); captures after the window's
// last day are never read; a series point is a stored capture, never an
// interpolated one; the latest capture of each UTC day stands for that day.

const W = require('../read-models/presentation/usual-words');
const { measuredViews, STREAMING_CATALOG_BASE_PLATFORMS } = require('../read-models/_metric-capability');

const RECENT_MAX = 6;
const HISTORY_MAX = 3;
const COMMENTS_MAX = 3;
const GAP_BREAK_DAYS = 10;
const CAPTION_RECENT = 90;
const CAPTION_HISTORY = 60;
const COMMENT_CHARS = 220;
const WINDOW_POST_SCAN = 60;
const HISTORY_SCAN = 80;
const EN = '–';
const THIN = ' ';

// ── small pure helpers ──────────────────────────────────────────────────────

function _day(v) {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v == null ? '' : v));
  return m ? m[1] : null;
}
function _dn(day) {
  const t = Date.parse(day + 'T00:00:00Z');
  return Number.isFinite(t) ? Math.round(t / 86400000) : null;
}
function _num(v) { return typeof v === 'number' && Number.isFinite(v) ? v : null; }
function _int(v) { const n = Number(v); return v != null && v !== '' && Number.isFinite(n) ? n : null; }
function _ref(day) { const d = _day(day); return d ? Number(d.slice(0, 4)) : null; }
function _r3(v) { return Math.round(v * 1000) / 1000; }

/** compact(n) → "842" · "12.3K" · "1.2M" (display only; exactText carries the digits). */
function compact(n) {
  const v = _num(n);
  if (v == null) return null;
  const a = Math.abs(v);
  const strip = (x) => String(x).replace(/\.0$/, '');
  if (a >= 1e6) return (v < 0 ? '−' : '') + strip((a / 1e6).toFixed(a >= 1e7 ? 0 : 1)) + 'M';
  if (a >= 1e4) return (v < 0 ? '−' : '') + strip((a / 1e3).toFixed(a >= 1e5 ? 0 : 1)) + 'K';
  return (v < 0 ? '−' : '') + W.wCount(a);
}
function signedCompact(n) {
  const v = _num(n);
  if (v == null || v === 0) return null;
  return (v > 0 ? '+' : '−') + compact(Math.abs(v));
}

function excerpt(text, max) {
  const t = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if (!t) return null;
  return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t;
}

/** The caption's first few words (the logo tile's only text). */
function lead(text) {
  const words = String(text == null ? '' : text).replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (!words.length) return null;
  const t = words.slice(0, 4).join(' ');
  return t.length > 32 ? t.slice(0, 31).trimEnd() + '…' : t + (words.length > 4 ? '…' : '');
}

function dayText(day, refYear) { return W.wDay(day, refYear) || null; }

/** "Oct 1–7" · "Sep 28 – Oct 4" (same shape deck.js prints for the week). */
function rangeText(from, to) {
  const a = _day(from); const b = _day(to);
  if (!a || !b) return null;
  if (a === b) return W.wDay(b, _ref(b));
  if (a.slice(0, 7) === b.slice(0, 7)) return W.wDay(a, _ref(a)) + EN + Number(b.slice(8, 10));
  return W.wDay(a, _ref(a)) + THIN + EN + THIN + W.wDay(b, _ref(b));
}

/** The glyph class of a post: a reel/short/clip, a longer video, or a photo. */
function typeKind(row) {
  const t = String((row && (row.post_type ?? row.postType)) || '').toLowerCase();
  if (/reel|short|clip|story/.test(t)) return 'reel';
  if (/video|live|stream/.test(t)) return 'video';
  if (/image|photo|carousel|post|picture|sidecar/.test(t)) return 'photo';
  return 'unknown';
}
function typeWord(kind) { return kind === 'reel' ? 'Reel' : kind === 'video' ? 'Video' : kind === 'photo' ? 'Photo' : ''; }

function platformName(base) { return W.platformName(base) || String(base || ''); }

function postCaption(row) {
  return row.caption || row.title || row.description || '';
}

/** One entry per UTC day (the day's LAST capture), oldest first, up to `toDay`. */
function dailyCaptures(rows, toDay) {
  const byDay = new Map();
  for (const r of rows) {
    const d = _day(r.captured_at);
    if (!d || (toDay && d > toDay)) continue;
    const prev = byDay.get(d);
    if (!prev || String(r.captured_at) >= String(prev.captured_at)) byDay.set(d, r);
  }
  return [...byDay.keys()].sort().map((d) => ({ ...byDay.get(d), day: d }));
}

function loadCaptures(db, postIds, toDay) {
  const out = new Map();
  if (!postIds.length) return out;
  const CHUNK = 100;
  for (let i = 0; i < postIds.length; i += CHUNK) {
    const ids = postIds.slice(i, i + CHUNK);
    const rows = db.prepare(`
      SELECT post_id, captured_at, likes, comments, views
        FROM post_metric_points
       WHERE post_id IN (${ids.map(() => '?').join(',')})
       ORDER BY post_id ASC, captured_at ASC
    `).all(...ids);
    const by = new Map();
    for (const r of rows) {
      if (!by.has(r.post_id)) by.set(r.post_id, []);
      by.get(r.post_id).push(r);
    }
    for (const [id, list] of by) out.set(id, dailyCaptures(list, toDay));
  }
  return out;
}

function freshenCovers(db, accountId, rows) {
  try {
    const { _freshenCoverRows } = require('../read-models/post-history-read-model');
    _freshenCoverRows(db, accountId, rows);
  } catch (_) { /* the stored cover stays as it was */ }
  return rows;
}

function catalogList() { return [...STREAMING_CATALOG_BASE_PLATFORMS]; }

const POST_COLS = `p.id, p.platform_key, p.base_platform, p.external_post_id, p.post_type, p.caption, p.title,
           p.description, p.published_at, p.url, json_extract(p.payload_json, '$.cover') AS cover_url`;

// Twitch stores VOD thumbnails as a size template (`thumb0-%{width}x%{height}.jpg`);
// unfilled, the link can never load and the post prints as a logo tile.
function fillCoverTemplate(url) {
  return typeof url === 'string' ? url.replace(/%\{width\}x%\{height\}/g, '640x360') : url;
}

function postRef(row, captionMax) {
  const kind = typeKind(row);
  return {
    postId: row.id,
    platform: row.platform_key,
    basePlatform: row.base_platform,
    platformName: platformName(row.base_platform),
    type: row.post_type || null,
    typeKind: kind,
    typeWord: typeWord(kind),
    coverUrl: fillCoverTemplate(row.cover_url) || null,
    caption: excerpt(postCaption(row), captionMax),
    // The first words, for the logo tile that stands in for a missing thumbnail.
    captionLead: lead(postCaption(row)),
    publishedText: dayText(_day(row.published_at), _ref(_day(row.published_at))),
  };
}

// ── posts-recent ────────────────────────────────────────────────────────────

function viewsOf(row, cap) {
  return measuredViews({ base_platform: row.base_platform, post_type: row.post_type, url: row.url, views: cap && cap.views });
}

function figureFor(key, label, cur, prev, sinceText) {
  if (cur == null) return null;
  const delta = prev != null ? cur - prev : null;
  return {
    key, label,
    value: cur,
    valueText: compact(cur),
    exactText: W.wCount(cur),
    deltaValue: delta && delta !== 0 ? delta : null,
    deltaText: delta && delta !== 0 ? signedCompact(delta) : null,
    deltaDir: delta && delta !== 0 ? (delta > 0 ? 'up' : 'down') : 'none',
    sinceText: delta && delta !== 0 ? sinceText : null,
  };
}

function windowPosts(db, accountId, from, to) {
  const cat = catalogList();
  const rows = db.prepare(`
    SELECT ${POST_COLS}
      FROM posts p
     WHERE p.account_id = ? AND p.deleted_at IS NULL
       AND p.base_platform NOT IN (${cat.map(() => '?').join(',')})
       AND p.published_at IS NOT NULL
       AND substr(p.published_at, 1, 10) BETWEEN ? AND ?
     ORDER BY p.published_at DESC, p.id DESC
     LIMIT ${WINDOW_POST_SCAN}
  `).all(accountId, ...cat, from, to);
  return dedupeReKeyed(rows);
}

// Facebook rotates a post's pfbid between sweeps, so one post can be stored
// twice under two ids (the stored rows are untouched here). Same platform, same
// caption, published within REKEY_DAYS → one post: the newest row (current
// figures) with the earliest published time (the later copy's time is often a
// synthetic noon). Short or empty captions are never merged.
const REKEY_DAYS = 3;
function _capKey(row) {
  const t = String(postCaption(row) || '').toLowerCase().replace(/\s+/g, ' ').trim();
  return t.length >= 12 ? t : null;
}
function dedupeReKeyed(rows) {
  const groups = new Map();
  const out = [];
  for (const row of rows) {
    const cap = _capKey(row);
    const key = cap ? row.platform_key + '\u0000' + cap : null;
    const day = Date.parse(_day(row.published_at) || '');
    const list = key ? (groups.get(key) || []) : [];
    const twin = list.find((g) => Number.isFinite(day) && Math.abs(g.day - day) <= REKEY_DAYS * 86400000);
    if (!twin) {
      const entry = { row, day, at: row.published_at };
      if (key) { list.push(entry); groups.set(key, list); }
      out.push(entry);
      continue;
    }
    if (row.id > twin.row.id) twin.row = row;
    if (String(row.published_at) < String(twin.at)) twin.at = row.published_at;
  }
  return out
    .map((e) => (e.row.published_at === e.at ? e.row : { ...e.row, published_at: e.at }))
    .sort((a, b) => (String(b.published_at) < String(a.published_at) ? -1 : String(b.published_at) > String(a.published_at) ? 1 : b.id - a.id));
}

function buildRecent(db, accountId, week, posts, caps) {
  const title = 'Recent posts';
  if (!posts.length) return { skip: 'Recent posts: nothing was posted in the window.', title };
  const ref = _ref(week.to);
  // 2026-10-22: every post in the window gets a tile. Present shows the first
  // RECENT_MAX (`posts`); the printed report lists them all (`allPosts`).
  const allTiles = posts.map((row) => {
    const list = caps.get(row.id) || [];
    const last = list.length ? list[list.length - 1] : null;
    const prev = list.length > 1 ? list[list.length - 2] : null;
    const since = prev ? 'since ' + dayText(prev.day, ref) : null;
    const figures = last ? [
      figureFor('views', 'Views', viewsOf(row, last), prev ? viewsOf(row, prev) : null, since),
      figureFor('likes', 'Likes', _int(last.likes), prev ? _int(prev.likes) : null, since),
      figureFor('comments', 'Comments', _int(last.comments), prev ? _int(prev.comments) : null, since),
    ].filter(Boolean) : [];
    return {
      ...postRef(row, CAPTION_RECENT),
      figures,
      notCaptured: figures.length === 0,
      asOfText: last ? 'as of ' + dayText(last.day, ref) : null,
      sinceText: prev ? since : null,
    };
  });
  const tiles = allTiles.slice(0, RECENT_MAX);
  const total = posts.length;
  return {
    key: 'posts-recent', kind: 'posts-recent', title,
    headline: total + (total === 1 ? ' new post' : ' new posts') + ' · ' + (rangeText(week.from, week.to) || ''),
    windowText: rangeText(week.from, week.to),
    total,
    moreCount: Math.max(0, total - tiles.length),
    posts: tiles,
    allPosts: allTiles,
  };
}

// ── post-history ────────────────────────────────────────────────────────────

/** Split a post's captured days into runs, breaking at gaps over GAP_BREAK_DAYS. */
function buildSeries(key, label, points, dMin, dSpan, refYear) {
  const pts = points.filter((p) => p.value != null);
  if (pts.length < 2) return null;
  const max = Math.max(...pts.map((p) => p.value));
  const placed = pts.map((p) => ({
    day: p.day,
    dayText: dayText(p.day, refYear),
    value: p.value,
    valueText: compact(p.value),
    fx: _r3((_dn(p.day) - dMin) / dSpan),
    fy: max > 0 ? _r3(p.value / max) : 0,
  }));
  const runs = [];
  let run = [placed[0]];
  const edge = new Set([0, placed.length - 1, placed.length - 2]);
  for (let i = 1; i < placed.length; i += 1) {
    if (_dn(placed[i].day) - _dn(placed[i - 1].day) > GAP_BREAK_DAYS) { runs.push(run); run = []; edge.add(i); edge.add(i - 1); }
    run.push(placed[i]);
  }
  runs.push(run);
  // Long series: a dot per capture smears, so dot only the edges.
  placed.forEach((pt, i) => { pt.dot = placed.length <= 12 || edge.has(i); });
  const cur = placed[placed.length - 1];
  const was = placed[placed.length - 2];
  const delta = cur.value - was.value;
  return {
    key, label,
    hero: { value: cur.value, valueText: cur.valueText, exactText: W.wCount(cur.value), dayText: cur.dayText },
    was: { value: was.value, valueText: was.valueText, dayText: was.dayText, text: 'was ' + was.valueText + ' on ' + was.dayText },
    deltaText: delta !== 0 ? signedCompact(delta) : null,
    deltaDir: delta === 0 ? 'none' : (delta > 0 ? 'up' : 'down'),
    runs,
    points: placed,
    broken: runs.length > 1,
    firstDayText: placed[0].dayText,
    lastDayText: cur.dayText,
  };
}

function buildHistory(db, accountId, week, windowRows) {
  const title = 'Post history';
  const cat = catalogList();
  const toDay = _day(week.to);
  const fromDay = _day(week.from);
  const cand = db.prepare(`
    SELECT ${POST_COLS}
      FROM posts p
     WHERE p.account_id = ? AND p.deleted_at IS NULL
       AND p.base_platform NOT IN (${cat.map(() => '?').join(',')})
       AND EXISTS (SELECT 1 FROM post_metric_points m
                    WHERE m.post_id = p.id AND substr(m.captured_at, 1, 10) BETWEEN ? AND ?)
       AND (SELECT COUNT(DISTINCT substr(m2.captured_at, 1, 10)) FROM post_metric_points m2
             WHERE m2.post_id = p.id AND substr(m2.captured_at, 1, 10) <= ?) >= 2
     ORDER BY p.published_at DESC, p.id DESC
     LIMIT ${HISTORY_SCAN}
  `).all(accountId, ...cat, fromDay, toDay, toDay);
  if (!cand.length) return { skip: 'Post history: no post has been captured on two different days yet.', title };

  const caps = loadCaptures(db, cand.map((r) => r.id), toDay);
  const refYear = _ref(toDay);
  const scored = [];
  for (const row of cand) {
    const list = caps.get(row.id) || [];
    if (list.length < 2) continue;
    const dMin = _dn(list[0].day);
    const dSpan = _dn(list[list.length - 1].day) - dMin;
    if (!(dSpan > 0)) continue;
    const viewPts = list.map((c) => ({ day: c.day, value: viewsOf(row, c) }));
    const likePts = list.map((c) => ({ day: c.day, value: _int(c.likes) }));
    const series = [
      buildSeries('views', 'Views', viewPts, dMin, dSpan, refYear),
      buildSeries('likes', 'Likes', likePts, dMin, dSpan, refYear),
    ].filter(Boolean);
    if (!series.length) continue;
    const move = Math.abs((series[0].hero.value - series[0].was.value));
    const pubDay = _day(row.published_at);
    scored.push({
      row, list, series, move,
      older: !(pubDay && pubDay >= fromDay),
      dMin, dSpan,
    });
  }
  if (!scored.length) return { skip: 'Post history: no post has two stored readings of one metric.', title };
  // Posts that are not brand new first (the window's new posts have their own
  // slide), then the biggest movement since the capture before.
  scored.sort((a, b) => (a.older === b.older ? 0 : (a.older ? -1 : 1)) || b.move - a.move || b.row.id - a.row.id);
  const picks = scored.slice(0, HISTORY_MAX);
  freshenCovers(db, accountId, picks.map((p) => p.row));
  const posts = picks.map((p) => ({
    ...postRef(p.row, CAPTION_HISTORY),
    captureCount: p.list.length,
    firstDayText: dayText(p.list[0].day, refYear),
    lastDayText: dayText(p.list[p.list.length - 1].day, refYear),
    series: p.series,
  }));
  return {
    key: 'post-history', kind: 'post-history', title,
    headline: 'How older posts moved',
    windowText: rangeText(week.from, week.to),
    posts,
  };
}

// ── post-comments ───────────────────────────────────────────────────────────

const COMMENT_LIKES_SQL =
  "COALESCE(c.likes, json_extract(c.payload_json, '$.likes'), json_extract(c.payload_json, '$.like_count'), " +
  "json_extract(c.payload_json, '$.likeCount'), json_extract(c.payload_json, '$.diggCount'), 0)";

function buildComments(db, accountId, week, posts) {
  const title = 'Top comments';
  if (!posts.length) return { skip: 'Top comments: nothing was posted in the window.', title };
  const ids = posts.map((p) => p.id);
  const rows = db.prepare(`
    SELECT c.id, c.post_id, c.platform_key, c.base_platform, c.author_name, c.text, c.posted_at,
           ${COMMENT_LIKES_SQL} AS likes_n
      FROM comments c
     WHERE c.account_id = ?
       AND c.post_id IN (${ids.map(() => '?').join(',')})
       AND c.text IS NOT NULL AND TRIM(c.text) <> ''
       AND c.captured_at = (SELECT MAX(c2.captured_at) FROM comments c2
                             WHERE c2.post_id = c.post_id AND c2.external_comment_id = c.external_comment_id)
       AND ${COMMENT_LIKES_SQL} > 0
     ORDER BY likes_n DESC, c.posted_at DESC, c.id ASC
     LIMIT ${COMMENTS_MAX}
  `).all(accountId, ...ids);
  if (!rows.length) return { skip: 'Top comments: no comment on the window’s posts has likes.', title };
  const byId = new Map(posts.map((p) => [p.id, p]));
  const ref = _ref(week.to);
  const comments = rows.map((r) => {
    const post = byId.get(r.post_id);
    const likes = Number(r.likes_n);
    const ps = post ? postRef(post, CAPTION_HISTORY) : null;
    return {
      commentId: r.id,
      platform: r.platform_key,
      basePlatform: r.base_platform,
      platformName: platformName(r.base_platform),
      author: r.author_name || null,
      text: excerpt(r.text, COMMENT_CHARS),
      likes,
      likesText: compact(likes),
      postedText: _day(r.posted_at) ? dayText(_day(r.posted_at), ref) : null,
      post: ps,
      postId: r.post_id,
      coverUrl: ps ? ps.coverUrl : null,
    };
  });
  return {
    key: 'post-comments', kind: 'post-comments', title,
    headline: 'Most-liked comments',
    windowText: rangeText(week.from, week.to),
    comments,
  };
}

// ── entry point ─────────────────────────────────────────────────────────────

/**
 * build(db, doc, brief, ctx) → [posts-recent, post-history, post-comments]
 * (each a slide or `{ skip, title }`).
 */
function build(db, doc, brief, ctx = {}) {
  const accountId = ctx && ctx.accountId;
  const wk = brief && brief.week ? brief.week : null;
  const from = wk ? _day(wk.from) : null;
  const to = wk ? _day(wk.to) : null;
  const titles = ['Recent posts', 'Post history', 'Top comments'];
  if (!db || !accountId || !from || !to) {
    return titles.map((t) => ({ skip: t + ': no week to read posts from.', title: t }));
  }
  const week = { from, to };
  let recentRows = [];
  let recent;
  try {
    recentRows = windowPosts(db, accountId, from, to);
    freshenCovers(db, accountId, recentRows);
    const caps = loadCaptures(db, recentRows.map((r) => r.id), to);
    recent = buildRecent(db, accountId, week, recentRows, caps);
  } catch (_) {
    recent = { skip: 'Recent posts: could not be read.', title: titles[0] };
  }
  let history;
  try { history = buildHistory(db, accountId, week, recentRows); } catch (_) {
    history = { skip: 'Post history: could not be read.', title: titles[1] };
  }
  let comments;
  try {
    freshenCovers(db, accountId, recentRows);
    comments = buildComments(db, accountId, week, recentRows);
  } catch (_) {
    comments = { skip: 'Top comments: could not be read.', title: titles[2] };
  }
  return [recent, history, comments];
}

module.exports = {
  build,
  // exported for the tests
  compact, signedCompact, typeKind, dailyCaptures, buildSeries, rangeText,
  dedupeReKeyed, GAP_BREAK_DAYS, RECENT_MAX, HISTORY_MAX, COMMENTS_MAX,
};
