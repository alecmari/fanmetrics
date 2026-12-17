'use strict';

// tests/opt-w1c-u21a-weekly-brief-round2.test.js — optimize-16 wave 1c, unit
// 2.1a, VERIFIER ROUND 2 (2026-09-25). Pins:
//   1. BLOCKER: a folded post never vanishes. Posts fold only into cards
//      that finish in the top 4; a folded card pushed below the cap by the
//      best post keeps its fold and names it (foldattack, hermetic).
//   2. Post days are Central (§4.2) in timing-context and its renderer twin.
//   3. Estimated publish days print "~" ("~Sep 16 · estimated" in full forms,
//      "~Sep 16" in lists).
//   4. The masthead counts EVERY capture-queue item; the totals reconcile
//      with the queue and with Coverage.
//   5. A plays move whose rate stepped up before this week and held is
//      "sustained": named in Steady, never a card.
//   6. A Coverage chip's date and age describe the same thing.
// Clone checks are READ-ONLY (node:sqlite readOnly) and skip without the
// clone; hermetic fixtures are SYNTHETIC (round numbers, "… Artist").

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const B = require('../electron/v2/read-models/weekly-brief-read-model.js');
const T = require('../electron/v2/read-models/presentation/timing-context.js');
const cq = require('../electron/v2/read-models/presentation/collection/capture-queue.js');

const TWIN_PATH = path.join(__dirname, '..', 'renderer/social/adapters/_shared/usual.js');
const { CLONE_FIXTURE, CLONE_FIXTURE_SKIP, CLONE_PROFILE_DIR } = require('./_clone-fixture.cjs');
const PROFILE = process.env.SA_U21A_CLONE_PROFILE || CLONE_PROFILE_DIR;
// 2026-09-27 optimize-16 held-writes: read the frozen fixture, not the live
// clone (which has since applied data changes 060-063 and would drift these
// pinned facts out from under the test).
const CLONE = CLONE_FIXTURE;
const skip = CLONE_FIXTURE_SKIP;
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';
const NOW = '2026-09-25T15:00:00Z';

const cache = new Map();
function brief(accountId, extra = {}) {
  const key = accountId + JSON.stringify(extra);
  if (cache.has(key)) return cache.get(key);
  const db = new DatabaseSync(CLONE, { readOnly: true });
  try {
    const b = B.loadWeeklyBrief(db, { accountId, now: NOW, ...extra });
    cache.set(key, b);
    return b;
  } finally { db.close(); }
}
function withClone(fn) {
  const db = new DatabaseSync(CLONE, { readOnly: true });
  try { return fn(db); } finally { db.close(); }
}
const everyMove = (b) => b.cards.concat(b.alsoUnusual, b.moreUnusualList);

// ── hermetic fixture ─────────────────────────────────────────────────────────

const SCHEMA = `
CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL, archived_at TEXT);
CREATE TABLE account_platforms (account_id TEXT, platform_key TEXT, base_platform TEXT, enabled INTEGER DEFAULT 1,
  label TEXT, username TEXT, persona_id TEXT);
CREATE TABLE daily_snapshots (account_id TEXT, platform_key TEXT, base_platform TEXT, snapshot_date TEXT, scraped_at TEXT,
  followers INTEGER, followers_source TEXT, monthly_listeners INTEGER, payload_json TEXT);
CREATE TABLE release_metric_points (account_id TEXT, release_id TEXT, platform_key TEXT, captured_at TEXT, streams INTEGER,
  source TEXT, payload_json TEXT);
CREATE TABLE releases (id TEXT PRIMARY KEY, account_id TEXT, title TEXT, release_date TEXT);
CREATE TABLE personas (id TEXT PRIMARY KEY, account_id TEXT, name TEXT, is_primary INTEGER DEFAULT 0);
CREATE TABLE posts (id INTEGER PRIMARY KEY, account_id TEXT, platform_key TEXT, base_platform TEXT, post_type TEXT,
  caption TEXT, title TEXT, description TEXT, url TEXT, published_at TEXT, deleted_at TEXT);
CREATE TABLE post_metric_points (post_id INTEGER, account_id TEXT, captured_at TEXT, views INTEGER, likes INTEGER);
`;
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();
const mondays = (n) => Array.from({ length: n }, (_, i) => iso(Date.parse('2026-06-29T00:00:00Z') + i * 7 * DAY).slice(0, 10));
const HOPS = [8, 12, 9, 11, 10, 7, 13, 10, 9, 11, 12];

function makeDb(name) {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  const ins = (table, row) => {
    const keys = Object.keys(row);
    db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map((k) => row[k]));
  };
  ins('accounts', { id: 'acc', name });
  let id = 100;
  const at = (pub, days) => iso(Date.parse(pub) + days * DAY);
  return {
    db,
    ins,
    account(pk, base, lastHop) {
      ins('account_platforms', { account_id: 'acc', platform_key: pk, base_platform: base, username: `artist${pk}` });
      let lvl = 5000;
      mondays(13).forEach((d, i) => {
        if (i > 0) lvl += i === 12 ? lastHop : HOPS[(i - 1) % HOPS.length];
        ins('daily_snapshots', { account_id: 'acc', platform_key: pk, base_platform: base, snapshot_date: d, scraped_at: `${d}T18:00:00.000Z`, followers: lvl, followers_source: 'exact' });
      });
    },
    post(pk, base, caption, pub, views, days = 2) {
      id += 1;
      ins('posts', { id, account_id: 'acc', platform_key: pk, base_platform: base, post_type: 'video', caption, url: `https://example.test/${id}`, published_at: pub });
      ins('post_metric_points', { post_id: id, account_id: 'acc', captured_at: at(pub, days), views, likes: 1 });
      return id;
    },
    peers(pk, base) {
      for (let k = 0; k < 5; k += 1) {
        const pub = iso(Date.parse('2026-08-01T12:00:00Z') + k * 3 * DAY);
        this.post(pk, base, `Peer clip ${pk} number ${k}`, pub, 100);
      }
    },
  };
}

// ── 1 · a folded post never vanishes ─────────────────────────────────────────

test('hermetic 1 (foldattack): a 100× post on an account ranked 6th is its own row, counted, never spent', () => {
  // The verifier's probe (SP/vw1c/foldattack.cjs): five +5,000 jumps outrank
  // the +900 Instagram jump, whose timing note names a 100× Instagram post.
  // Before: the post was folded into the Instagram move (then an Also row
  // with no fold), spent, and on no card, in no row and outside the count.
  const f = makeDb('Attack Artist');
  f.account('instagram', 'instagram', 900);
  for (const pk of ['tiktok', 'tiktok_2', 'facebook', 'twitch', 'soundcloud']) f.account(pk, pk.replace(/_\d+$/, ''), 5000);
  f.peers('instagram', 'instagram');
  const big = f.post('instagram', 'instagram', 'The biggest clip we ever posted', '2026-09-16T12:00:00.000Z', 10000);
  const b = B.loadWeeklyBrief(f.db, { accountId: 'acc', now: NOW });
  const ig = everyMove(b).find((c) => c.id === 'audience:instagram');
  assert.ok(ig.rank > 4, 'the Instagram move finished outside the top 4');
  assert.equal(ig.folded, null, 'no fold into a card that is not on the page');
  const row = everyMove(b).find((c) => c.id === `post:${big}`);
  assert.ok(row, 'the 100× post is its own move');
  assert.match(row.sentence || row.headline, /reached 10,000 views by Sep 18, 100× usual/);
  assert.equal(b.whatChanged.total, everyMove(b).length);
  assert.equal(b.whatChanged.total, 7, 'six follower jumps and the post');
  // Every unusual post is somewhere in What changed: a card, a row, or a fold.
  const s = JSON.stringify({ cards: b.cards, also: b.alsoUnusual, more: b.moreUnusualList });
  assert.ok(s.includes(`"postId":${big}`) || s.includes(`post:${big}`));
});

test('hermetic 1: a folded card pushed below the cap by the best post keeps its fold and names it', () => {
  const f = makeDb('Push Artist');
  f.account('instagram', 'instagram', 900); // rank 4 of the series moves
  for (const pk of ['tiktok', 'facebook', 'soundcloud']) f.account(pk, pk, 5000);
  f.account('tiktok_2', 'tiktok', 11); // steady: no card, no timing note
  f.peers('instagram', 'instagram');
  f.peers('tiktok_2', 'tiktok');
  const clip = f.post('instagram', 'instagram', 'Instagram clip around the jump', '2026-09-16T12:00:00.000Z', 1000); // 10×
  const best = f.post('tiktok_2', 'tiktok', 'A different clip on the second TikTok', '2026-09-17T12:00:00.000Z', 20000); // 200×
  const b = B.loadWeeklyBrief(f.db, { accountId: 'acc', now: NOW });
  assert.equal(b.cards[0].id, `post:${best}`, 'the 200× post outranks every follower jump');
  const ig = everyMove(b).find((c) => c.id === 'audience:instagram');
  assert.equal(ig.rank, 5, 'pushed below the cap');
  assert.ok(ig.folded, 'its fold stays with it');
  assert.equal(ig.folded.postId, clip);
  assert.equal(ig.foldedText, 'Around the same time: the Sep 16 video "Instagram clip around the jump" reached 1,000 views by Sep 18, 10× usual (usual ≈ 100 views at 2 days).');
  assert.ok(ig.sentence.endsWith(ig.foldedText), ig.sentence);
  // The folded clip is said once: in that row, never its own move.
  assert.ok(!everyMove(b).some((c) => c.id === `post:${clip}`));
});

// ── 2 · Central post days in timing-context (both runtimes) ──────────────────

const TIMING_POSTS = [
  { id: 1, publishedAt: '2026-09-16T03:01:11Z', type: 'short' }, // 10:01 PM Sep 15 Central
  { id: 2, publishedAt: '2026-09-16T18:05:44.043Z', type: 'video' }, // a millisecond fraction: estimated
  { id: 3, publishedAt: '2026-09-17', type: 'image' }, // a bare day, kept as written
  { id: 4, publishedAt: '2026-09-18T00:00:00.000Z', type: 'reel' }, // UTC midnight = a bare day
];
const BASE = { date: '2026-09-14', at: '2026-09-14T19:00:00.000Z' };
const NEXT = { date: '2026-09-21', at: '2026-09-21T19:00:00.000Z' };

test('timing-context: post days are Central days, estimated days carry "~", in the main process and the renderer twin', async () => {
  const R = await import(TWIN_PATH);
  for (const [name, M] of [['main', T], ['twin', R]]) {
    const list = M.postsInInterval(TIMING_POSTS, BASE, NEXT).posts;
    assert.deepEqual(list.map((p) => [p.id, p.date, p.precision]), [
      [1, '2026-09-15', 'exact'], [2, '2026-09-16', 'estimated'], [3, '2026-09-17', 'day'], [4, '2026-09-18', 'day'],
    ], name);
    assert.equal(M.postsPhrase(list.slice(0, 3), 2026), 'the Sep 15 short, the ~Sep 16 video and the Sep 17 photo', name);
    assert.equal(M.postsPhrase(list, 2026), '4 posts, the first Sep 15 and the last Sep 18', name);
  }
  assert.deepEqual(R.postsInInterval(TIMING_POSTS, BASE, NEXT), T.postsInInterval(TIMING_POSTS, BASE, NEXT));
});

test('CLONE 2: Elias\'s YouTube note and Posted this week agree on the short\'s Central day (Sep 15)', { skip }, () => {
  const b = brief(MAX);
  const yt = b.cards.find((c) => c.id === 'audience:youtube');
  assert.equal(yt.timing.lead, 'Posted between the Sep 14 and Sep 21 readings (timing only, ±7 days): the Sep 15 short and the Sep 19 short.');
  assert.equal(yt.timing.posts[0].id, 1646);
  assert.equal(yt.timing.posts[0].date, '2026-09-15', 'was Sep 16 (the UTC day of 03:01Z)');
  const short = b.postedThisWeek.items.find((x) => x.postId === 1646);
  assert.equal(short.day, '2026-09-15');
  assert.match(b.postedThisWeek.text, /^7 posts: Short Sep 15 on YouTube/);
});

// ── 3 · estimated publish days ───────────────────────────────────────────────

test('CLONE 3: estimated publish days print "~" — in full on the card, compact in the list', { skip }, () => {
  const b = brief(MAX);
  const card = b.cards.find((c) => c.id === 'post:1648');
  assert.equal(card.post.publishedPrecision, 'estimated');
  assert.equal(card.post.publishedText, '~Sep 16 · estimated');
  assert.ok(card.headline.includes('", posted ~Sep 16 · estimated, reached 154,657 views by Sep 21,'), card.headline);
  const items = b.postedThisWeek.items;
  const fb = items.find((x) => x.postId === 1647); // the Sep 16 video, also estimated
  assert.equal(fb.precision, 'estimated');
  assert.equal(fb.dayText, '~Sep 16');
  assert.ok(fb.text.startsWith('Video ~Sep 16 on Facebook'), fb.text);
  assert.ok(b.postedThisWeek.text.includes('Video ~Sep 16 on Facebook (84,278 views as of Sep 21)'), b.postedThisWeek.text);
  // Exact days never carry the mark.
  const reel = items.find((x) => x.postId === 1651);
  assert.equal(reel.dayText, 'Sep 15');
  assert.ok(!/~Sep 15/.test(b.postedThisWeek.text));
  // No quoted relative label is invented: the label is not stored.
  assert.doesNotMatch(JSON.stringify(b), /estimated from "/);
  const k = brief(DELIA).cards.find((c) => c.kind === 'post');
  assert.equal(k.post.publishedText, '~Sep 22 · estimated');
});

// ── 4 · the masthead counts every capture-queue item ─────────────────────────

test('CLONE 4: the masthead counts the whole capture queue, and the totals reconcile with Coverage', { skip }, () => {
  for (const [id, n, readerText] of [
    [MAX, 4, 'Waiting on 4 team captures: Apple Music, Pandora, SubmitHub and Daily Playlists.'],
    [DELIA, 3, 'Waiting on 3 team captures: Apple Music and Daily Playlists.'],
  ]) {
    const w = brief(id);
    const r = brief(id, { role: 'reader' });
    const queue = withClone((db) => cq.loadCaptureQueue({ db, accountId: id, now: NOW }));
    assert.equal(queue.items.length, n, 'the Connections queue total');
    assert.equal(w.needsYou.captureTotal, n);
    assert.deepEqual(w.needsYou.captureAll.map((x) => x.key), queue.items.map((x) => x.key));
    assert.equal(w.masthead.lead.captures, n);
    assert.ok(w.masthead.leadText.endsWith(` · ${n} captures to do`), w.masthead.leadText);
    assert.ok(r.masthead.leadText.endsWith(` · waiting on ${n} team captures`), r.masthead.leadText);
    assert.equal(r.needsYou.captureNextReader, readerText);
    // queue total = raised in Coverage / What's missing + listed in Capture next + beyond its cap.
    const sp = w.needsYou.captureSplit;
    assert.equal(sp.total, n);
    assert.equal(sp.raisedAbove + sp.listed + sp.beyondCap, n);
    assert.equal(sp.listed, w.needsYou.captureNext.length);
    // Each item the writer's list leaves out is raised above it.
    const raised = queue.items.filter((it) => !w.needsYou.captureNext.some((x) => x.key === it.key));
    for (const it of raised) {
      const inMissing = w.missing.some((m) => m.key === it.key);
      const onChip = w.coverage.chips.some((c) => c.lane === 'team' && c.platform === String(it.key).split(':')[1]);
      assert.ok(inMissing || onChip, `${it.key} is raised in Coverage`);
    }
  }
  // Elias: Coverage says "3 need a capture" (three SOURCES: Daily Playlists,
  // SubmitHub, Apple Music); the queue holds 4 captures — those three plus
  // Pandora's track sources, owed by a Current source (listed in Capture next).
  const m = brief(MAX);
  assert.match(m.coverage.summary.text, /· 3 need a capture ·/);
  assert.deepEqual(m.needsYou.captureNext.map((x) => x.key), ['pandora:track-sources']);
  assert.deepEqual(m.needsYou.captureSplit, { total: 4, raisedAbove: 3, listed: 1, beyondCap: 0 });
});

// ── 5 · sustained plays are not this week's news ─────────────────────────────

test('CLONE 5: "Pantomime" and "Middle of Nowhere" held a level reached before this week — named in Steady, never a card', { skip }, () => {
  const b = brief(MAX);
  const moves = everyMove(b).map((c) => c.id);
  for (const rid of ['97cf33e3-e299-4985-84be-8d0e94d1b2d7', '6b991335-dfb8-4e20-9951-f2424753170f']) {
    assert.ok(!moves.includes(`release:spotify:${rid}`), `was a card or row: ${rid}`);
  }
  assert.deepEqual(b.steady.sustained.map((x) => x.text), [
    'Spotify plays of "Pantomime": ≈ 567 a week · usual ≈ +45 · week to Sep 12: ≈ 523 a week',
    'Spotify plays of "Middle of Nowhere": ≈ 670 a week · usual ≈ +163 · week to Sep 12: ≈ 575 a week',
  ]);
  assert.equal(b.steady.sustainedText, 'Still higher than a usual week, as the week before: Spotify plays of "Pantomime" and Spotify plays of "Middle of Nowhere".');
  // "Paper Lanterns" moved THIS week (≈ 1,159 a week after ≈ 638; usual ≈ +718): still a card.
  const cooler = b.cards.find((c) => c.id === 'release:spotify:a5d9e8ea-b200-4c31-bb1b-4686176d515c');
  assert.ok(cooler, 'this week\'s change is news');
  assert.equal(b.whatChanged.total, 8, 'was 10');
});

test('hermetic 5: a song that stepped up two weeks ago and held is sustained; one that stepped up this week is news', () => {
  const f = makeDb('Plays Artist');
  f.ins('releases', { id: 'held', account_id: 'acc', title: 'Held Song', release_date: '2025-01-01' });
  f.ins('releases', { id: 'fresh', account_id: 'acc', title: 'Fresh Song', release_date: '2025-01-01' });
  const days = mondays(13);
  const series = {
    held: [0, 50, 50, 50, 50, 50, 50, 50, 50, 50, 500, 500, 520], // up two weeks ago, then held
    fresh: [0, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 520], // up this week
  };
  for (const [rid, adds] of Object.entries(series)) {
    let total = 10000;
    days.forEach((d, i) => {
      total += adds[i];
      f.ins('release_metric_points', { account_id: 'acc', release_id: rid, platform_key: 'spotify', captured_at: `${d}T18:00:00.000Z`, streams: total, source: 'exact' });
    });
  }
  const b = B.loadWeeklyBrief(f.db, { accountId: 'acc', now: NOW });
  const ids = everyMove(b).map((c) => c.id);
  assert.ok(ids.includes('release:spotify:fresh'), ids.join(', '));
  assert.ok(!ids.includes('release:spotify:held'), ids.join(', '));
  const held = b.steady.sustained.find((x) => x.key === 'release:spotify:held');
  assert.ok(held);
  assert.equal(held.text, 'Spotify plays of "Held Song": 520 a week · usual ≈ +50 · week to Sep 14: 500 a week');
  assert.equal(held.higher, true);
});

// ── 6 · a Coverage chip's date and age agree ─────────────────────────────────

test('CLONE 6: a data-through date is paired with "captured N days ago"; a collection day with "N days old"', { skip }, () => {
  for (const id of [MAX, DELIA]) {
    const b = brief(id);
    const apple = b.coverage.chips.find((c) => c.platform === 'apple' && c.lane === 'team');
    assert.equal(apple.dateText, 'through Sep 19');
    assert.equal(apple.ageText, 'captured 4 days ago', 'was "4 days old" beside Sep 19 (captured Sep 21)');
    assert.equal(apple.ageBasis, 'captured');
    for (const c of b.coverage.all) {
      if (!c.ageText) continue;
      if (/^through /.test(c.dateText || '')) assert.match(c.ageText, /^captured /, c.name);
      else assert.match(c.ageText, / days? old$/, c.name);
    }
  }
  const sub = brief(MAX).coverage.chips.find((c) => c.platform === 'submithub');
  assert.deepEqual([sub.dateText, sub.ageText], ['Jun 15', '102 days old']);
});
