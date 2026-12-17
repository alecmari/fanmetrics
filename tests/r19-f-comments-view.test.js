'use strict';

// 1.9 Plan F task 11 (P8): the Comments view. Fan questions and regulars as
// comment-intel gives them, where fans write from (Task 4's places), and one
// line saying how many comments the app read out of how many the platforms
// report (Z3, from comment_capture_outcomes).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { loadCommentsView } = require('../electron/v2/read-models/comments-view-read-model');
const { fanQuestions, regulars } = require('../electron/v2/read-models/comment-intel-read-model');
const { loadFanPlaces } = require('../electron/v2/read-models/fan-places-read-model');
const { causalVerbIn } = require('../electron/v2/read-models/presentation/timing-context');
const { world } = require('./helpers/r19-f-world');

const NOW = '2026-11-15T15:00:00.000Z';
const worlds = [];
function mk() { const x = world({ now: NOW }); worlds.push(x); return x; }
test.after(() => { for (const x of worlds) x.close(); });

function maxWorld() {
  const x = mk();
  x.account('acc-mel', 'Elias Thorne');
  x.ins('account_platforms', { account_id: 'acc-mel', platform_key: 'instagram', username: 'eliasthorne' });
  const day = '2026-11-09';
  [['Denver', 'US', 412], ['Berlin', 'DE', 300], ['London', 'GB', 200], ['Chicago', 'US', 150], ['Toronto', 'CA', 120], ['Sydney', 'AU', 90], ['Reading', 'GB', 30]]
    .forEach(([name, code, listeners]) => x.geo({ platform_key: 'spotify', captured_at: day, name, code, listeners }));
  x.geo({ platform_key: 'instagram', captured_at: day, name: 'Lisbon', code: 'PT', listeners: null });
  // Five posts for a regular, a fan question, and six places asked for.
  const posts = [1, 2, 3, 4, 5].map((i) => x.post({ account_id: 'acc-mel', external_post_id: `ig-${i}` }));
  const at = (d) => `2026-11-${String(d).padStart(2, '0')}T12:00:00.000Z`;
  posts.forEach((p, i) => x.comment({ account_id: 'acc-mel', post_id: p, author_name: 'reg', text: 'love it', posted_at: at(5 + i) }));
  const c = (author_name, text, d) => x.comment({ account_id: 'acc-mel', post_id: posts[0], author_name, text, posted_at: at(d) });
  c('a', 'when are you coming to denver?', 12);
  c('b', 'berlin please', 12);
  c('c', 'london!!', 12);
  c('d', 'chicago', 12);
  c('e', 'toronto', 13);
  c('f', 'sydney', 13);
  c('g', 'lisbon', 13);
  c('h', 'reading this on the bus', 13);
  c('@eliasthorne', 'thanks all?', 14);

  // Z3 outcomes. A read twice (the newer one counts), B stopped early, C on
  // TikTok, D gave no count, E skipped, F 120 days old.
  const o = (row) => x.outcome({ account_id: 'acc-mel', ...row });
  o({ platform_key: 'instagram', external_post_id: 'A', captured_at: '2026-10-01T10:00:00.000Z', reported_count: 300, read_count: 80 });
  o({ platform_key: 'instagram', external_post_id: 'A', captured_at: '2026-11-10T10:00:00.000Z', reported_count: 320, read_count: 100 });
  o({ platform_key: 'instagram', external_post_id: 'B', captured_at: '2026-11-01T10:00:00.000Z', reported_count: 100, read_count: 20, truncated: 1 });
  o({ platform_key: 'tiktok', external_post_id: 'C', captured_at: '2026-11-02T10:00:00.000Z', reported_count: 60, read_count: 20 });
  o({ platform_key: 'youtube', external_post_id: 'D', captured_at: '2026-10-20T10:00:00.000Z', reported_count: null, read_count: 12 });
  o({ platform_key: 'instagram', external_post_id: 'E', captured_at: '2026-11-05T10:00:00.000Z', reported_count: 0, read_count: 0, skipped_reason: 'zero_commentCount' });
  o({ platform_key: 'instagram', external_post_id: 'F', captured_at: '2026-07-18T10:00:00.000Z', reported_count: 1000, read_count: 500 });
  return x;
}

const w = maxWorld();
const WORDS = path.join(w.dir, 'words');
fs.writeFileSync(WORDS, 'reading\nnice\n');

function viewOf(x) { return loadCommentsView(x.db, { accountId: 'acc-mel', now: NOW, wordListPath: WORDS }); }
function view() { return viewOf(w); }

function onlyNoCountWorld() {
  const x = mk();
  x.account('acc-mel', 'Elias Thorne');
  x.outcome({ platform_key: 'youtube', external_post_id: 'y1', captured_at: '2026-11-01T10:00:00.000Z', reported_count: null, read_count: 5 });
  x.outcome({ platform_key: 'youtube', external_post_id: 'y2', captured_at: '2026-11-02T10:00:00.000Z', reported_count: null, read_count: 7 });
  x.outcome({ platform_key: 'facebook', external_post_id: 'f1', captured_at: '2026-11-03T10:00:00.000Z', reported_count: null, read_count: 1 });
  return x;
}

test('the newest outcome per post, and posts with no count left out of the ratio', () => {
  const c = view().coverage;
  assert.deepEqual([c.read, c.reported, c.withCount, c.noCount], [140, 480, 3, 1]);
  assert.equal(c.text, 'Read 140 of 480 comments on 3 posts');
  assert.ok(c.notes.includes('1 post gave no comment count and is left out of this line'));
});

test('TikTok says first page only', () => {
  const t = view().coverage.platforms.find((p) => p.platformKey === 'tiktok');
  assert.deepEqual([t.firstPageOnly, t.note], [true, 'TikTok: first page of comments only']);
});

test('stopped early and skipped are counted, old outcomes are not', () => {
  const c = view().coverage;
  assert.deepEqual([c.stoppedEarly, c.skipped, c.posts], [1, 1, 5]);
});

test('no counts at all: says so instead of 0 of 0', () => {
  assert.equal(viewOf(onlyNoCountWorld()).coverage.text, 'No comment counts from the platforms in the last 90 days');
});

test('questions and regulars are the comment-intel answers', () => {
  assert.deepEqual(view().questions, fanQuestions(w.db, 'acc-mel'));
  assert.deepEqual(view().regulars, regulars(w.db, 'acc-mel'));
  assert.ok(view().questions.rows.length >= 1);
  assert.ok(view().regulars.rows.length >= 1);
});

test('it says the comments stay on this Mac; plain words', () => {
  const v = view();
  assert.equal(v.heldHere.thisMacOnly, true);
  for (const t of [v.coverage.text, ...v.coverage.notes]) { assert.equal(causalVerbIn(t), null); assert.doesNotMatch(t, /degraded/i); }
});

// ── Beyond the brief's six ────────────────────────────────────────────────

test('per platform: the same counts, and only TikTok is first page only', () => {
  const by = Object.fromEntries(view().coverage.platforms.map((p) => [p.platformKey, p]));
  assert.deepEqual(Object.keys(by), ['instagram', 'tiktok', 'youtube']);
  const ig = by.instagram;
  assert.deepEqual([ig.posts, ig.read, ig.reported, ig.withCount, ig.noCount, ig.stoppedEarly, ig.skipped], [3, 120, 420, 2, 0, 1, 1]);
  assert.deepEqual([ig.firstPageOnly, ig.note], [false, null]);
  const yt = by.youtube;
  assert.deepEqual([yt.read, yt.reported, yt.withCount, yt.noCount], [null, null, 0, 1]);
  assert.equal(yt.text, 'No comment counts from the platforms in the last 90 days');
  assert.equal(by.tiktok.text, 'Read 20 of 60 comments on 1 post');
});

test('no counts at all: nothing is 0 of 0, and the plural note', () => {
  const c = viewOf(onlyNoCountWorld()).coverage;
  assert.deepEqual([c.read, c.reported, c.withCount, c.noCount, c.posts], [null, null, 0, 3, 3]);
  assert.ok(c.notes.includes('3 posts gave no comment count and are left out of this line'));
  assert.ok(c.notes.includes("A platform's count can include replies; the app reads top-level comments"));
});

test('a post skipped on its newest read counts as skipped only', () => {
  const x = mk();
  x.account('acc-mel', 'Elias Thorne');
  x.outcome({ external_post_id: 'p', captured_at: '2026-11-01T10:00:00.000Z', reported_count: 50, read_count: 10, truncated: 1 });
  x.outcome({ external_post_id: 'p', captured_at: '2026-11-08T10:00:00.000Z', reported_count: 0, read_count: 0, skipped_reason: 'zero_commentCount' });
  const c = viewOf(x).coverage;
  assert.deepEqual([c.posts, c.skipped, c.stoppedEarly, c.withCount, c.noCount, c.read], [1, 1, 0, 0, 0, null]);
  assert.deepEqual(c.notes, ["A platform's count can include replies; the app reads top-level comments"]);
});

test('places: the first five of where fans ask, plus how many wait to be confirmed', () => {
  const v = view();
  const full = loadFanPlaces(w.db, { accountId: 'acc-mel', now: NOW, wordListPath: WORDS });
  assert.ok(full.places.length > 5);
  assert.deepEqual(v.places.rows, full.places.slice(0, 5));
  assert.equal(v.places.more, full.places.length - 5);
  assert.equal(v.places.toConfirmCount, full.toConfirm.length);
  assert.equal(v.places.toConfirmCount, 1);
});

test('the source is the comments this Mac holds, with seven facts', () => {
  const v = view();
  assert.deepEqual(Object.keys(v.sourceFacts).sort(),
    ['basis', 'capturedAt', 'capturedBy', 'dataThrough', 'dataThroughBasis', 'precision', 'source']);
  assert.equal(v.sourceFacts.basis, 'comments this Mac holds');
  // Final review m4: it also reads events and place_name_answers (through loadFanPlaces).
  assert.deepEqual(v.heldHere.tables, ['comments', 'comment_capture_outcomes', 'events', 'place_name_answers']);
  assert.equal(v.available, true);
});

test('no account: not available, and nothing reads as zero', () => {
  const v = loadCommentsView(w.db, { accountId: '', now: NOW, wordListPath: WORDS });
  assert.equal(v.available, false);
  assert.equal(v.coverage.read, null);
  assert.equal(v.coverage.text, 'No comment counts from the platforms in the last 90 days');
});

// ── Fix round 1 ───────────────────────────────────────────────────────────

function outcomesWorld(rows) {
  const x = mk();
  x.account('acc-mel', 'Elias Thorne');
  for (const r of rows) x.outcome(r);
  return x;
}

test('a read with no comments list is not a read of zero, and keeps the earlier good read', () => {
  const c = viewOf(outcomesWorld([
    { external_post_id: 'A', captured_at: '2026-11-01T10:00:00.000Z', reported_count: 300, read_count: 100 },
    { external_post_id: 'A', captured_at: '2026-11-10T10:00:00.000Z', reported_count: 320, read_count: null, stop_reason: 'timeout' },
  ])).coverage;
  assert.equal(c.text, 'Read 100 of 300 comments on 1 post');
  assert.deepEqual([c.read, c.reported, c.withCount, c.noRead, c.noCount, c.posts], [100, 300, 1, 0, 0, 1]);
});

test('a post with a count but never read is left out and said once', () => {
  const one = viewOf(outcomesWorld([
    { external_post_id: 'A', captured_at: '2026-11-01T10:00:00.000Z', reported_count: 300, read_count: 100 },
    { external_post_id: 'B', captured_at: '2026-11-02T10:00:00.000Z', reported_count: 50, read_count: null, stop_reason: 'timeout' },
  ])).coverage;
  assert.equal(one.text, 'Read 100 of 300 comments on 1 post');
  assert.deepEqual([one.noRead, one.noCount, one.posts], [1, 0, 2]);
  assert.ok(one.notes.includes('1 post has a comment count but was not read and is left out of this line'));
  assert.equal(one.platforms[0].noRead, 1);
  const three = viewOf(outcomesWorld(['B', 'C', 'D'].map((id, i) => (
    { external_post_id: id, captured_at: `2026-11-0${i + 2}T10:00:00.000Z`, reported_count: 50, read_count: null }
  )))).coverage;
  assert.equal(three.text, 'No comment counts from the platforms in the last 90 days');
  assert.deepEqual([three.read, three.reported, three.noRead], [null, null, 3]);
  assert.ok(three.notes.includes('3 posts have a comment count but were not read and are left out of this line'));
});

test('stopped early and skipped still come from the newest outcome', () => {
  const c = viewOf(outcomesWorld([
    { external_post_id: 'A', captured_at: '2026-11-01T10:00:00.000Z', reported_count: 300, read_count: 100, truncated: 1 },
    { external_post_id: 'A', captured_at: '2026-11-10T10:00:00.000Z', reported_count: 320, read_count: null, truncated: 0 },
  ])).coverage;
  assert.equal(c.stoppedEarly, 0);
  assert.deepEqual([c.read, c.reported], [100, 300]);
});

test('every counted post reports 0: says so, never "Read 0 of 0"', () => {
  const one = viewOf(outcomesWorld([
    { external_post_id: 'A', captured_at: '2026-11-01T10:00:00.000Z', reported_count: 0, read_count: 0 },
  ])).coverage;
  assert.equal(one.text, 'No comments reported on 1 post in the last 90 days');
  assert.deepEqual([one.read, one.reported, one.withCount], [0, 0, 1]);
  const three = viewOf(outcomesWorld(['A', 'B', 'C'].map((id) => (
    { external_post_id: id, captured_at: '2026-11-01T10:00:00.000Z', reported_count: 0, read_count: 0 }
  )))).coverage;
  assert.equal(three.text, 'No comments reported on 3 posts in the last 90 days');
  assert.equal(three.platforms[0].text, 'No comments reported on 3 posts in the last 90 days');
  for (const t of [one.text, three.text]) assert.equal(causalVerbIn(t), null);
});

test('a read larger than the count keeps both figures, with a note', () => {
  const one = viewOf(outcomesWorld([
    { external_post_id: 'A', captured_at: '2026-11-01T10:00:00.000Z', reported_count: 5, read_count: 9 },
    { external_post_id: 'B', captured_at: '2026-11-01T10:00:00.000Z', reported_count: 50, read_count: 10 },
  ])).coverage;
  assert.equal(one.text, 'Read 19 of 55 comments on 2 posts');
  assert.equal(one.readOverCount, 1);
  assert.equal(one.platforms[0].readOverCount, 1);
  assert.ok(one.notes.includes("On 1 post the app read more comments than the platform's count; a platform's count can lag"));
  const three = viewOf(outcomesWorld(['A', 'B', 'C'].map((id) => (
    { external_post_id: id, captured_at: '2026-11-01T10:00:00.000Z', reported_count: 1, read_count: 2 }
  )))).coverage;
  assert.equal(three.readOverCount, 3);
  assert.ok(three.notes.includes("On 3 posts the app read more comments than the platform's count; a platform's count can lag"));
  for (const t of three.notes) assert.equal(causalVerbIn(t), null);
  assert.equal(view().coverage.readOverCount, 0);
});

test('newest is by the instant, and a tie goes to the row written last', () => {
  // Two spellings of one instant: the one written last wins, whatever the string order.
  const tie = viewOf(outcomesWorld([
    { external_post_id: 'A', captured_at: '2026-11-01T10:00:00.000Z', reported_count: 50, read_count: 1 },
    { external_post_id: 'A', captured_at: '2026-11-01T10:00:00Z', reported_count: 50, read_count: 9 },
  ])).coverage;
  assert.deepEqual([tie.read, tie.reported, tie.posts], [9, 50, 1]);
  const tie2 = viewOf(outcomesWorld([
    { external_post_id: 'A', captured_at: '2026-11-01T10:00:00Z', reported_count: 50, read_count: 9 },
    { external_post_id: 'A', captured_at: '2026-11-01T10:00:00.000Z', reported_count: 50, read_count: 1 },
  ])).coverage;
  assert.deepEqual([tie2.read, tie2.reported], [1, 50]);
  // By instant, not string: an offset time later in the day than its string reads.
  const byInstant = viewOf(outcomesWorld([
    { external_post_id: 'A', captured_at: '2026-11-01T20:00:00.000Z', reported_count: 50, read_count: 1 },
    { external_post_id: 'A', captured_at: '2026-11-01T18:00:00-05:00', reported_count: 50, read_count: 7 },
  ])).coverage;
  assert.equal(byInstant.read, 7);
});

test('the 90-day edge on both sides', () => {
  const nowMs = Date.parse(NOW);
  const iso = (ms) => new Date(ms).toISOString();
  const edge = nowMs - 90 * 24 * 60 * 60 * 1000;
  const c = viewOf(outcomesWorld([
    { external_post_id: 'at-edge', captured_at: iso(edge), reported_count: 10, read_count: 1 },
    { external_post_id: 'past-edge', captured_at: iso(edge - 1), reported_count: 1000, read_count: 100 },
    { external_post_id: 'at-now', captured_at: iso(nowMs), reported_count: 20, read_count: 2 },
    { external_post_id: 'after-now', captured_at: iso(nowMs + 1), reported_count: 3000, read_count: 300 },
  ])).coverage;
  assert.deepEqual([c.posts, c.read, c.reported], [2, 3, 30]);
  // A post whose newest outcome is after now uses its newest inside the window.
  const back = viewOf(outcomesWorld([
    { external_post_id: 'A', captured_at: iso(nowMs - 1000), reported_count: 40, read_count: 4 },
    { external_post_id: 'A', captured_at: iso(nowMs + 1000), reported_count: 400, read_count: 40 },
  ])).coverage;
  assert.deepEqual([back.read, back.reported], [4, 40]);
});
