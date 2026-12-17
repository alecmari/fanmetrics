'use strict';

// read-models/comments-view-read-model.js — P8, the Comments view (1.9 Plan F,
// task 11, with Z3's coverage line).
//
// One read for the Comments screen: fan questions and regulars exactly as
// comment-intel gives them, the first five places fans ask for (Task 4), and
// one honest line saying how many comments the app read out of how many the
// platforms report, from comment_capture_outcomes.
//
//   loadCommentsView(db, { accountId, now, wordListPath })
//     → { available, questions, regulars, places, coverage, heldHere, sourceFacts }
//
// Coverage reads the newest outcome per (platform_key, external_post_id)
// captured in the 90 days before `now` for skipped and stopped early; the
// figures in "read X of Y" come from the newest non-skipped outcome that has
// both a count and a read. A post that gave no comment count is counted in
// noCount, one with a count but no read in noRead; both are left out of the
// line, never read as 0 of 0. A post skipped on its newest read is counted in
// `skipped` only.
//
// Read-only: reads no platform, writes nothing.

const { heldHere } = require('./presentation/held-here');
const { sourceFactsForComments } = require('./presentation/source-facts');
const { fanQuestions, regulars } = require('./comment-intel-read-model');
const { loadFanPlaces } = require('./fan-places-read-model');

const COVERAGE_DAYS = 90;
const PLACES_SHOWN = 5;
// events and place_name_answers are read through loadFanPlaces.
const HELD_TABLES = Object.freeze(['comments', 'comment_capture_outcomes', 'events', 'place_name_answers']);
const REPLIES_NOTE = "A platform's count can include replies; the app reads top-level comments";
const NO_COUNTS_TEXT = `No comment counts from the platforms in the last ${COVERAGE_DAYS} days`;
const TIKTOK_NOTE = 'TikTok: first page of comments only';
const DAY_MS = 24 * 60 * 60 * 1000;

function _hasTable(db, name) {
  try {
    return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  } catch (_) {
    return false;
  }
}

function _posts(n) { return n === 1 ? '1 post' : `${n} posts`; }

function _noCountNote(n) {
  return n === 1
    ? '1 post gave no comment count and is left out of this line'
    : `${n} posts gave no comment count and are left out of this line`;
}

function _noReadNote(n) {
  return n === 1
    ? '1 post has a comment count but was not read and is left out of this line'
    : `${n} posts have a comment count but were not read and are left out of this line`;
}

function _readOverNote(n) {
  return `On ${_posts(n)} the app read more comments than the platform's count; a platform's count can lag`;
}

function _isTikTok(platformKey, basePlatform) {
  const base = String(basePlatform || platformKey || '').toLowerCase().split(/[_:]/)[0];
  return base === 'tiktok';
}

function _skipped(r) { return r.skipped_reason != null && String(r.skipped_reason) !== ''; }

// Counts over a list of posts ({ newest, pair, hasCount } from _postOutcomes).
// read/reported are null when no post has a usable pair, so nothing reads as
// 0 of 0.
function _tally(posts) {
  const t = { posts: posts.length, read: 0, reported: 0, withCount: 0, noCount: 0, noRead: 0, readOverCount: 0, stoppedEarly: 0, skipped: 0 };
  for (const p of posts) {
    if (_skipped(p.newest)) { t.skipped += 1; continue; }
    if (Number(p.newest.truncated) === 1) t.stoppedEarly += 1;
    if (p.pair) {
      t.withCount += 1;
      t.reported += Number(p.pair.reported_count);
      t.read += Number(p.pair.read_count);
      // Both figures stay as stored; a platform's count can lag the page.
      if (Number(p.pair.read_count) > Number(p.pair.reported_count)) t.readOverCount += 1;
    } else if (p.hasCount) {
      // A count, but no read came back with a comments list: absent, not 0.
      t.noRead += 1;
    } else {
      t.noCount += 1;
    }
  }
  if (t.withCount === 0) { t.read = null; t.reported = null; }
  if (t.withCount === 0) t.text = NO_COUNTS_TEXT;
  else if (t.reported === 0) t.text = `No comments reported on ${_posts(t.withCount)} in the last ${COVERAGE_DAYS} days`;
  else t.text = `Read ${t.read} of ${t.reported} comments on ${_posts(t.withCount)}`;
  return t;
}

/**
 * Each post's outcomes captured in the 90 days before now, newest first.
 *   newest   — the newest outcome (says skipped and stopped early)
 *   pair     — the newest non-skipped outcome with both a reported_count and
 *              a read_count; a read with no comments list (read_count NULL) is
 *              not a read of zero and never cancels an earlier good read
 *   hasCount — some non-skipped outcome has a reported_count
 */
function _postOutcomes(db, accountId, nowMs) {
  if (!_hasTable(db, 'comment_capture_outcomes')) return [];
  const fromMs = nowMs - COVERAGE_DAYS * DAY_MS;
  let rows = [];
  try {
    rows = db.prepare(`SELECT id, platform_key, base_platform, external_post_id, captured_at, reported_count,
                              read_count, skipped_reason, truncated
                         FROM comment_capture_outcomes WHERE account_id = ?`).all(accountId);
  } catch (_) {
    return [];
  }
  const byPost = new Map();
  for (const r of rows) {
    const at = Date.parse(r.captured_at);
    if (!Number.isFinite(at) || at < fromMs || at > nowMs) continue;
    const k = `${r.platform_key}\0${r.external_post_id}`;
    if (!byPost.has(k)) byPost.set(k, []);
    byPost.get(k).push({ ...r, _at: at });
  }
  const out = [];
  for (const list of byPost.values()) {
    // Newest by the instant the stored time stands for; a tie goes to the row
    // written last (the larger rowid).
    list.sort((a, b) => (b._at - a._at) || (Number(b.id) - Number(a.id)));
    const live = list.filter((r) => !_skipped(r));
    out.push({
      platformKey: String(list[0].platform_key),
      basePlatform: list[0].base_platform,
      at: list[0]._at,
      newest: list[0],
      pair: live.find((r) => r.reported_count != null && r.read_count != null) || null,
      hasCount: live.some((r) => r.reported_count != null),
    });
  }
  return out;
}

function _coverage(posts) {
  const all = _tally(posts);
  const byPlatform = new Map();
  for (const p of posts) {
    if (!byPlatform.has(p.platformKey)) byPlatform.set(p.platformKey, { base: p.basePlatform, rows: [] });
    byPlatform.get(p.platformKey).rows.push(p);
  }
  const platforms = [...byPlatform.keys()].sort().map((platformKey) => {
    const { base, rows: list } = byPlatform.get(platformKey);
    const firstPageOnly = _isTikTok(platformKey, base);
    return { platformKey, ..._tally(list), firstPageOnly, note: firstPageOnly ? TIKTOK_NOTE : null };
  });
  const notes = [REPLIES_NOTE];
  if (all.noCount > 0) notes.push(_noCountNote(all.noCount));
  if (all.noRead > 0) notes.push(_noReadNote(all.noRead));
  if (all.readOverCount > 0) notes.push(_readOverNote(all.readOverCount));
  return { ...all, platforms, notes };
}

function _places(db, accountId, now, wordListPath) {
  const fp = loadFanPlaces(db, { accountId, now, wordListPath });
  return {
    fp,
    places: {
      rows: fp.places.slice(0, PLACES_SHOWN),
      more: Math.max(0, fp.places.length - PLACES_SHOWN),
      toConfirmCount: fp.toConfirm.length,
    },
  };
}

function loadCommentsView(db, { accountId, now, wordListPath } = {}) {
  const nowMs = Number.isFinite(Date.parse(now)) ? Date.parse(now) : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  if (!db || typeof accountId !== 'string' || !accountId) {
    return {
      available: false,
      questions: null,
      regulars: null,
      places: { rows: [], more: 0, toConfirmCount: 0 },
      coverage: _coverage([]),
      heldHere: heldHere(HELD_TABLES),
      sourceFacts: sourceFactsForComments({}),
    };
  }

  const outcomes = _postOutcomes(db, accountId, nowMs);
  const { fp, places } = _places(db, accountId, nowIso, wordListPath);

  // The newest read behind this view: a comment read or an outcome.
  let newestMs = Date.parse(fp.sourceFacts && fp.sourceFacts.capturedAt);
  if (!Number.isFinite(newestMs)) newestMs = null;
  for (const o of outcomes) if (newestMs == null || o.at > newestMs) newestMs = o.at;

  return {
    available: true,
    questions: fanQuestions(db, accountId),
    regulars: regulars(db, accountId),
    places,
    coverage: _coverage(outcomes),
    heldHere: heldHere(HELD_TABLES),
    sourceFacts: sourceFactsForComments({ newestCapturedAt: newestMs == null ? null : new Date(newestMs).toISOString() }),
  };
}

module.exports = {
  loadCommentsView,
  COVERAGE_DAYS,
  REPLIES_NOTE,
  NO_COUNTS_TEXT,
  TIKTOK_NOTE,
};
