'use strict';

// tests/opt-w1c-u21a-weekly-brief-fix.test.js — optimize-16 wave 1c, unit
// 2.1a FIX ROUND (2026-09-25). Pins the five verifier findings:
//   1. §4.6 metric label: a likes-based post figure carries post-performance's
//      label verbatim ("likes (Facebook doesn't report views for photos and
//      text posts)") on the card and in Posted this week.
//   2. A partial own 7-day figure names its sample ("78 of 81 songs") and its
//      passport carries the ◐ mark (exact.mark 'partial', sample {n, of}).
//   3. Rounded levels carry ≈ in the T1 / T2 sentences, not only the change.
//   4. Best post is creative-aware (Content's grouping + groupPerformance);
//      a folded creative never also becomes the best-post card.
//      2026-09-25 optimize-16 w1c verifier round: "new" is now "posted this
//      week, or posted the week before and first read this week" (was: first
//      14 days), and a folded clip also spends every upload Content's
//      suggestion row calls the same creative, so Elias's Facebook Voice upload
//      (Sep 14, 485×, first read Sep 14) is no longer a second Voice card.
//   5. A future-dated pitch is not "Date unknown"; goals get a Central day
//      (no ISO instant leaks into windowEnd); goals off pace are tested with
//      real rows.
// Clone checks are READ-ONLY (node:sqlite readOnly) and skip without the
// clone; the hermetic block seeds SYNTHETIC rows (round numbers, "Post
// Artist"), none of which is a product value.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const B = require('../electron/v2/read-models/weekly-brief-read-model.js');
const PP = require('../electron/v2/read-models/presentation/post-performance.js');
const { OUTLIER_MULTIPLE } = require('../electron/v2/report/outlier-rule.js');
const SPM = require('../electron/v2/read-models/_same-post-match.js');
const cs = require('../electron/v2/read-models/presentation/collection/collector-status.js');

const { CLONE_FIXTURE } = require('./_clone-fixture.cjs');
// 2026-09-27: read the FROZEN fixture, not the clone profile. The clone app
// writes to its profile DB while running (cross-post grouping), which made
// the "also on YouTube and TikTok" suffix appear under this test.
const CLONE = process.env.SA_U21A_CLONE_PROFILE
  ? path.join(process.env.SA_U21A_CLONE_PROFILE, 'fanmetrics.sqlite')
  : CLONE_FIXTURE;
const skip = fs.existsSync(CLONE) ? false : 'the read-only clone is not on this machine';
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';
const NOW = '2026-09-25T15:00:00Z';

const cache = new Map();
function brief(accountId) {
  if (cache.has(accountId)) return cache.get(accountId);
  const db = new DatabaseSync(CLONE, { readOnly: true });
  try {
    const b = B.loadWeeklyBrief(db, { accountId, now: NOW });
    cache.set(accountId, b);
    return b;
  } finally { db.close(); }
}
function withClone(fn) {
  const db = new DatabaseSync(CLONE, { readOnly: true });
  try { return fn(db); } finally { db.close(); }
}
const everyMove = (b) => b.cards.concat(b.alsoUnusual, b.moreUnusualList);

// ── 1 · the §4.6 metric label ────────────────────────────────────────────────

test('CLONE fix 1: Delia\'s likes-based post card says what the figure is, with post-performance\'s own label', { skip }, () => {
  const b = brief(DELIA);
  const card = b.cards.find((c) => c.kind === 'post');
  assert.ok(card, 'Delia has a post card');
  const label = withClone((db) => PP.loadPostPerformance(db, DELIA, { asOf: b.week.to, postIds: [card.post.postId] }).results[0].metric.label);
  assert.equal(label, "likes (Facebook doesn't report views for photos and text posts)");
  // 2026-09-27 optimize-16: fixture refreshed after reboot (data through
  // Sep 27) moved the anchor to Sep 27, so the figure's capture date is now
  // Sep 27 (recomputed directly from loadWeeklyBrief on the fixture).
  assert.ok(card.headline.includes(`70 ${label} by Sep 27`), card.headline);
  assert.equal(card.post.metricLabel, label);
  assert.equal(card.post.figure.label, label);
  assert.equal(card.passport.metric.label, label);
});

test('CLONE fix 1: Posted this week names why a figure is likes (Elias\'s Photo, Delia\'s Post)', { skip }, () => {
  const max = brief(MAX);
  const photo = max.postedThisWeek.items.find((x) => x.postId === 1650);
  assert.ok(photo, 'the Sep 17 Instagram photo is listed');
  assert.equal(photo.text, "Photo Sep 17 on Instagram (82 likes as of Sep 21; Instagram doesn't report views for photos)");
  assert.equal(photo.figure.label, "likes (Instagram doesn't report views for photos)");
  const kit = brief(DELIA);
  // 2026-09-27 optimize-16: fixture refreshed after reboot (data through
  // Sep 27) moved the anchor to Sep 27, so the capture date is Sep 27
  // (recomputed directly from loadWeeklyBrief on the fixture).
  assert.ok(kit.postedThisWeek.text.includes("70 likes as of Sep 27; Facebook doesn't report views for photos and text posts"), kit.postedThisWeek.text);
  // Views figures carry no note.
  const reel = max.postedThisWeek.items.find((x) => x.postId === 1651);
  assert.equal(reel.text, 'Reel Sep 15 on Instagram (4,221,780 views as of Sep 21)');
  for (const b of [max, kit]) assert.ok(JSON.stringify(b).includes("doesn't report views"));
});

// ── 2 · a partial own 7-day figure ──────────────────────────────────────────

test('CLONE fix 2: Delia\'s Spotify own 7-day figure is partial and names 78 of 81 songs', { skip }, () => {
  const row = brief(DELIA).ledger.find((r) => r.key === 'spotify_own_7d_check');
  assert.ok(row && row.own);
  assert.equal(row.own.value, 5892);
  assert.equal(row.own.partial, true);
  assert.deepEqual({ n: row.own.sample.n, of: row.own.sample.of }, { n: 78, of: 81 });
  assert.equal(row.own.text, "5,892 in the 7 days to Sep 20 (Spotify's own figure, 78 of 81 songs)");
  const p = row.own.passport;
  assert.equal(p.exact.mark, 'partial');
  assert.deepEqual({ n: p.exact.sample.n, of: p.exact.sample.of }, { n: 78, of: 81 });
  assert.equal(p.period.label, 'last 7 days');
  assert.equal(p.period.to, '2026-09-20');
  assert.equal(p.period.from, '2026-09-14');
  // Recomputed from the clone: 78 of the Sep 20 capture's 81 rows carry a 7-day figure.
  const r = withClone((db) => db.prepare(`SELECT COUNT(*) AS of, SUM(json_extract(payload_json,'$.last7dStreams') IS NOT NULL) AS n,
      SUM(json_extract(payload_json,'$.last7dStreams')) AS s FROM release_metric_points
      WHERE account_id = ? AND platform_key = 'spotify' AND substr(captured_at,1,10) = '2026-09-20'`).get(DELIA));
  assert.deepEqual({ n: Number(r.n), of: Number(r.of), s: Number(r.s) }, { n: 78, of: 81, s: 5892 });
});

test('CLONE fix 2: a complete own figure prints no sample and no ◐ mark (Elias)', { skip }, () => {
  const row = brief(MAX).ledger.find((r) => r.key === 'spotify_own_7d_check');
  assert.ok(row && row.own);
  assert.equal(row.own.partial, false);
  assert.equal(row.own.text, "4,637 in the 7 days to Sep 20 (Spotify's own figure)");
  assert.equal(row.own.passport.exact.mark, null);
  assert.equal(row.own.passport.exact.sample, null);
});

// ── 3 · rounded levels carry ≈ ───────────────────────────────────────────────

test('CLONE fix 3: the YouTube card marks both rounded levels, matching the ledger', { skip }, () => {
  const b = brief(MAX);
  const yt = everyMove(b).find((c) => c.id === 'audience:youtube');
  assert.ok(yt, 'the YouTube subscriber move is on Today');
  const text = yt.headline || yt.sentence;
  assert.ok(text.includes('rose ≈ +460, from ≈ 6,260 on Sep 14 to ≈ 6,720 on Sep 21 (≈ +7%)'), text);
  const row = b.ledger.find((r) => r.key === 'social:youtube');
  assert.equal(row.latestText, '≈ 6,720');
  // Every card level read from a display-rounded reading (step > 0) carries ≈.
  for (const c of brief(MAX).cards.concat(brief(DELIA).cards)) {
    if (!c.readings || !c.headline || (c.family !== 'audience' && c.family !== 'gauge')) continue;
    for (const r of [c.readings.base, c.readings.new]) {
      if (r.step > 0) assert.ok(c.headline.includes(`≈ ${B.fmtCount(r.value)} on`) || c.headline.includes(`were ≈ ${B.fmtCount(r.value)}`), `${c.id}: ${c.headline}`);
    }
  }
});

// ── 4 · best post: new, creative-aware, highest same-age ratio ───────────────

test('CLONE fix 4: Elias\'s best-post card is the Facebook reaction video (Sep 16, 136× same age); the Voice clip is said once', { skip }, () => {
  // 2026-09-25 optimize-16 w1c verifier round: was post:1631, the Facebook
  // Voice upload (485×). That upload was posted AND first read on Sep 14,
  // before the week, and Content suggests it is the same clip as the
  // Instagram reel 1651 already folded into the Instagram card, so its slot
  // goes to the next subject (§1.3 Q6).
  const b = brief(MAX);
  const card = b.cards.find((c) => c.kind === 'post');
  assert.ok(card);
  assert.equal(card.id, 'post:1648');
  assert.equal(card.post.basis, PP.BASIS.SAME_AGE);
  assert.equal(card.post.badge.text, '136×');
  assert.equal(card.post.publishedDay, '2026-09-16');
  assert.equal(card.post.beforeWeek, false);
  assert.equal(card.beforeWeek, false);
  // 2026-09-25 optimize-16 w1c round 2: 1648's publish day is estimated (§4.2), so it prints "~Sep 16 · estimated".
  assert.ok(card.headline.includes(', posted ~Sep 16 · estimated, reached 154,657 views by Sep 21, 136× usual (usual ≈ 1,137 views at 5 days).'), card.headline);
  assert.equal(card.rank, 1);
  // The Instagram card still folds the Voice reel (the unit's pinned fact).
  const ig = b.cards.find((c) => c.id === 'audience:instagram');
  assert.equal(ig.folded.postId, 1651);
  // No Voice upload is a move of its own: not Facebook 1631 (485×), not TikTok 1644 (35×).
  for (const id of [1631, 1644, 1646, 1651]) assert.ok(!everyMove(b).some((c) => c.id === `post:${id}`), `post:${id}`);
});

test('CLONE fix 4 (invariant): the best-post card is the highest same-age ratio among this week\'s unfolded creatives', { skip }, () => {
  // 2026-09-25 optimize-16 w1c verifier round: "this week's" = posted inside
  // the week, or posted in the 7 days before and first read inside the week
  // (was: published in the last 14 days); a creative Content suggests is the
  // same clip as a folded one is out too.
  for (const id of [MAX, DELIA]) {
    const b = brief(id);
    const card = b.cards.find((c) => c.kind === 'post') || b.alsoUnusual.find((c) => c.kind === 'post');
    const foldedIds = b.cards.filter((c) => c.folded).map((c) => Number(c.folded.postId));
    const preFrom = new Date(Date.parse(`${b.week.from}T00:00:00Z`) - 7 * 86400000).toISOString().slice(0, 10);
    const perf = withClone((db) => PP.loadPostPerformance(db, id, { asOf: b.week.to, refYear: 2026 }).results);
    const rows = withClone((db) => db.prepare(`SELECT p.id, p.platform_key, p.base_platform, p.caption, p.title, p.description, p.published_at,
        (SELECT MIN(captured_at) FROM post_metric_points m WHERE m.post_id = p.id AND (m.views IS NOT NULL OR m.likes IS NOT NULL)) AS first_read
        FROM posts p WHERE p.account_id = ? AND p.deleted_at IS NULL`).all(id));
    const keys = new Map(rows.map((p) => [Number(p.id), B.creativeKey(p)]));
    const firstDay = new Map(rows.map((p) => [Number(p.id), p.first_read ? cs.ctDay(p.first_read) : null]));
    const sug = new Map();
    for (const g of SPM.suggestSameCreatives(rows.filter((r) => !['spotify', 'youtubemusic'].includes(r.base_platform)))) {
      for (const pid of g.postIds) sug.set(Number(pid), g.suggestionId);
    }
    const spent = new Set();
    for (const f of foldedIds) {
      spent.add(keys.get(f));
      if (sug.has(f)) spent.add(`s:${sug.get(f)}`);
    }
    const isSpent = (pid) => spent.has(keys.get(pid)) || (sug.has(pid) && spent.has(`s:${sug.get(pid)}`));
    const inWeek = (d) => !!d && d >= b.week.from && d <= b.week.to;
    const eligible = perf.filter((r) => r.publish && r.figure && inWeek(r.figure.date)
      && (inWeek(r.publish.day) || (r.publish.day >= preFrom && r.publish.day < b.week.from && inWeek(firstDay.get(Number(r.postId)))))
      && r.basis === PP.BASIS.SAME_AGE && r.ratio >= OUTLIER_MULTIPLE && !isSpent(Number(r.postId)));
    const top = eligible.sort((x, y) => (Number(!inWeek(x.publish.day)) - Number(!inWeek(y.publish.day))) || y.ratio - x.ratio)[0] || null;
    if (!top) { assert.equal(card, undefined, id); continue; }
    assert.ok(card, `${id}: a post card exists`);
    assert.equal(card.id, `post:${top.postId}`, id);
    // A clip is said once: never both folded and the best-post card.
    assert.ok(!isSpent(Number(card.post.postId)), id);
  }
});

test('CLONE fix 4: Delia\'s Sep 22 post is one creative (Facebook + Instagram), named, never added', { skip }, () => {
  const b = brief(DELIA);
  const card = b.cards.find((c) => c.kind === 'post');
  assert.equal(card.id, 'post:1655');
  assert.ok(card.post.group, 'grouped by caption as Content groups it');
  assert.equal(card.post.group.uploads, 2);
  assert.deepEqual(card.post.group.others.map((o) => o.postId), [1656]);
  assert.equal(card.post.group.alsoOnText, 'Also posted on Instagram.');
  assert.ok(!card.headline.includes('78'), 'the two uploads\' likes are never added (70 + 8)');
  const pt = b.postedThisWeek;
  // 2026-09-27 optimize-16: fixture refreshed after reboot (data through
  // Sep 27) moved the anchor to Sep 27, so the week window is now Sep 21 →
  // Sep 27 (was Sep 18 → Sep 24); recomputed directly from loadWeeklyBrief
  // on the fixture — the Sep 18 Facebook video now falls before the week
  // and drops out, leaving only the Sep 22 post (2 uploads: Facebook +
  // Instagram).
  assert.equal(pt.count, 1);
  assert.equal(pt.uploads, 2);
  assert.ok(pt.text.startsWith('1 post (2 uploads): Post ~Sep 22 on Facebook (70 likes as of Sep 27;'), pt.text);
  assert.ok(pt.text.endsWith(', also on Instagram'), pt.text);
  const item = pt.items.find((x) => x.postId === 1655);
  assert.deepEqual(item.uploads.map((u) => u.postId).sort(), [1655, 1656]);
});

// ── the creative key is Content's, exactly ───────────────────────────────────

function rendererCreativeKey() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer/social/screens/content/posts.js'), 'utf8');
  const grab = (name) => {
    const m = src.match(new RegExp(`export function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}\\n`));
    assert.ok(m, `renderer ${name} found`);
    return m[0].replace(/^export /, '');
  };
  // eslint-disable-next-line no-new-func
  return new Function(`${grab('normCaption')}\n${grab('creativeKey')}\nreturn { normCaption, creativeKey };`)();
}

test('CLONE parity: creativeKey mirrors Content\'s renderer creativeKey on every clone post', { skip }, () => {
  const R = rendererCreativeKey();
  const rows = withClone((db) => db.prepare(`SELECT p.id, p.caption, p.title, p.description, g.group_id
      FROM posts p LEFT JOIN post_group_overrides g ON g.post_id = p.id AND g.undone_at IS NULL
     WHERE p.deleted_at IS NULL`).all());
  assert.ok(rows.length > 500);
  const blank = (v) => v == null || String(v).trim() === '';
  for (const r of rows) {
    // The shape the content adapter hands creativeKey (post-history-read-model).
    const vm = {
      id: r.id,
      caption: r.caption || r.title || r.description || 'Untitled post',
      captionMissing: blank(r.caption) && blank(r.title) && blank(r.description),
      groupId: r.group_id || null,
    };
    assert.equal(B.creativeKey(r), R.creativeKey(vm), `post ${r.id}`);
  }
});

test('parity (synthetic): overrides win, untitled posts stand alone, hashtags and punctuation fold', () => {
  const R = rendererCreativeKey();
  const cases = [
    { id: 1, caption: 'Hello World! #tag', group_id: null },
    { id: 2, caption: null, title: null, description: '  ', group_id: null },
    { id: 3, caption: 'x', group_id: 'mg-a' },
    { id: 4, caption: '🎵🎵', group_id: null },
    { id: 5, caption: null, title: 'A Title', group_id: 'solo:5' },
  ];
  for (const c of cases) {
    const vm = {
      id: c.id,
      caption: c.caption || c.title || c.description || 'Untitled post',
      captionMissing: [c.caption, c.title, c.description].every((v) => v == null || String(v).trim() === ''),
      groupId: c.group_id,
    };
    assert.equal(B.creativeKey(c), R.creativeKey(vm), `case ${c.id}`);
  }
  assert.equal(B.creativeKey(cases[0]), 'c:hello world');
});

// ── hermetic: grouping, overrides, future pitches, goals ─────────────────────

const ACC = 'acc-posts';
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();

function seedPosts({ override = false } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL, archived_at TEXT);
    CREATE TABLE personas (id TEXT PRIMARY KEY, account_id TEXT, name TEXT, is_primary INTEGER DEFAULT 0);
    CREATE TABLE account_platforms (account_id TEXT, platform_key TEXT, base_platform TEXT, enabled INTEGER DEFAULT 1,
      label TEXT, username TEXT, persona_id TEXT);
    CREATE TABLE daily_snapshots (account_id TEXT, platform_key TEXT, base_platform TEXT, snapshot_date TEXT, scraped_at TEXT,
      followers INTEGER, followers_source TEXT, monthly_listeners INTEGER, payload_json TEXT);
    CREATE TABLE posts (id INTEGER PRIMARY KEY, account_id TEXT, platform_key TEXT, base_platform TEXT, post_type TEXT,
      caption TEXT, title TEXT, description TEXT, url TEXT, published_at TEXT, deleted_at TEXT);
    CREATE TABLE post_metric_points (post_id INTEGER, account_id TEXT, captured_at TEXT, views INTEGER, likes INTEGER);
    CREATE TABLE post_group_overrides (post_id INTEGER UNIQUE, account_id TEXT, group_id TEXT, source TEXT, undone_at TEXT);
    CREATE TABLE pitch_submissions (id INTEGER PRIMARY KEY, account_id TEXT, platform_key TEXT, track_title TEXT,
      date_pitched TEXT, date_resolved TEXT, status TEXT);
    CREATE TABLE goals (id TEXT PRIMARY KEY, account_id TEXT, type TEXT, title TEXT, target REAL, window_unit TEXT,
      window_anchor TEXT, marker TEXT, platform TEXT, metric_key TEXT, baseline_value REAL, baseline_at TEXT, status TEXT,
      created_at TEXT, archived_at TEXT);
  `);
  const ins = (table, row) => {
    const keys = Object.keys(row);
    db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map((k) => row[k]));
  };
  ins('accounts', { id: ACC, name: 'Post Artist' });
  for (const pk of ['tiktok', 'youtube']) {
    ins('account_platforms', { account_id: ACC, platform_key: pk, base_platform: pk, username: 'postartist' });
    // Steady followers so the week has an anchor (Sep 21) and nothing else is unusual.
    for (let i = 0; i < 13; i += 1) {
      const d = iso(Date.parse('2026-06-29T00:00:00Z') + i * 7 * DAY).slice(0, 10);
      ins('daily_snapshots', { account_id: ACC, platform_key: pk, base_platform: pk, snapshot_date: d, scraped_at: `${d}T18:00:00.000Z`, followers: 5000 + i * 10, followers_source: 'exact' });
    }
  }
  let id = 100;
  const post = (pk, caption, publishedAt, views2d) => {
    id += 1;
    ins('posts', { id, account_id: ACC, platform_key: pk, base_platform: pk, post_type: 'video', caption, url: `https://example.test/${pk}/${id}`, published_at: publishedAt });
    ins('post_metric_points', { post_id: id, account_id: ACC, captured_at: iso(Date.parse(publishedAt) + 2 * DAY), views: views2d, likes: 1 });
    return id;
  };
  // Five peers per platform, 100 views at 2 days, inside the 90-day window.
  for (const pk of ['tiktok', 'youtube']) {
    for (let k = 0; k < 5; k += 1) post(pk, `Peer clip ${pk} ${k}`, iso(Date.parse('2026-08-01T12:00:00Z') + k * 3 * DAY), 100);
  }
  // One creative on two platforms (same caption, tags and punctuation differ).
  const tt = post('tiktok', 'New single out now! #music', '2026-09-19T12:00:00.000Z', 1000); // 10×
  const yt = post('youtube', 'new single OUT NOW #song', '2026-09-19T13:00:00.000Z', 400); // 4×
  // Another creative on YouTube, 3×.
  const other = post('youtube', 'Tour dates announced', '2026-09-18T12:00:00.000Z', 300);
  if (override) {
    // The owner split the TikTok upload off and grouped it with the tour clip.
    ins('post_group_overrides', { post_id: tt, account_id: ACC, group_id: 'mg-tour', source: 'manual' });
    ins('post_group_overrides', { post_id: other, account_id: ACC, group_id: 'mg-tour', source: 'manual' });
  }
  // Pitches: one dated in the future, one undated SubmitHub, one 10 days old.
  ins('pitch_submissions', { account_id: ACC, platform_key: 'dailyplaylists', track_title: 'Future Song', date_pitched: '2026-10-02', status: 'pending' });
  ins('pitch_submissions', { account_id: ACC, platform_key: 'submithub', track_title: 'Undated Song', date_pitched: '', status: 'pending' });
  ins('pitch_submissions', { account_id: ACC, platform_key: 'dailyplaylists', track_title: 'Recent Song', date_pitched: '2026-09-15', status: 'pending' });
  // Goals: a weekly cadence of 5 posts (1 in the window: behind) and one of 1 (achieved).
  ins('goals', { id: 'g-behind', account_id: ACC, type: 'content_cadence', title: 'Post 5 times a week', target: 5, window_unit: 'week', window_anchor: '2026-09-01', marker: '', platform: 'tiktok', metric_key: '', status: 'active', created_at: '2026-09-01T00:00:00Z' });
  ins('goals', { id: 'g-ok', account_id: ACC, type: 'content_cadence', title: 'Post once a week', target: 1, window_unit: 'week', window_anchor: '2026-09-01', marker: '', platform: 'tiktok', metric_key: '', status: 'active', created_at: '2026-09-01T00:00:00Z' });
  return { db, ids: { tt, yt, other } };
}

test('hermetic fix 4: one creative on two platforms → one best-post card, its best upload, the other named', () => {
  const { db, ids } = seedPosts();
  const b = B.loadWeeklyBrief(db, { accountId: ACC, now: NOW });
  const posts = everyMove(b).filter((c) => c.kind === 'post');
  assert.equal(posts.length, 1, 'one best-post card, never one per upload');
  const card = b.cards.find((c) => c.kind === 'post');
  assert.equal(card.id, `post:${ids.tt}`);
  assert.equal(card.post.badge.text, '10×');
  assert.equal(card.post.creativeKey, 'c:new single out now');
  assert.deepEqual(card.post.group.others.map((o) => o.postId), [ids.yt]);
  assert.equal(card.post.group.alsoOnText, 'Also posted on YouTube.');
  assert.ok(card.headline.includes('reached 1,000 views by Sep 21, 10× usual'), card.headline);
  // Posted this week: 2 creatives, 3 uploads; figures never added (1,400).
  assert.equal(b.postedThisWeek.count, 2);
  assert.equal(b.postedThisWeek.uploads, 3);
  assert.ok(!b.postedThisWeek.text.includes('1,400'));
  assert.ok(b.postedThisWeek.text.includes('Video Sep 19 on TikTok (1,000 views as of Sep 21), also on YouTube'), b.postedThisWeek.text);
});

test('hermetic fix 4: the owner\'s override wins over the caption', () => {
  const { db, ids } = seedPosts({ override: true });
  const b = B.loadWeeklyBrief(db, { accountId: ACC, now: NOW });
  const card = b.cards.find((c) => c.kind === 'post');
  assert.equal(card.id, `post:${ids.tt}`);
  assert.equal(card.post.creativeKey, 'g:mg-tour');
  assert.deepEqual(card.post.group.others.map((o) => o.postId), [ids.other]);
  // The YouTube upload with the TikTok caption is now its own creative.
  const yt = b.postedThisWeek.items.find((x) => x.postId === ids.yt);
  assert.equal(yt.creativeKey, 'c:new single out now');
  assert.equal(yt.alsoOn.length, 0);
});

test('hermetic fix 5: a future-dated pitch has its own band, not "Date unknown"', () => {
  const { db } = seedPosts();
  const pw = B.loadWeeklyBrief(db, { accountId: ACC, now: NOW }).needsYou.pitchesWaiting;
  assert.equal(pw.total, 3);
  const byKey = Object.fromEntries(pw.bands.map((x) => [x.key, x]));
  assert.equal(byKey.date_future.count, 1);
  assert.equal(byKey.date_future.label, 'Dated after today');
  assert.deepEqual(byKey.date_future.titles, ['Future Song']);
  assert.equal(byKey.date_unknown.count, 1);
  assert.equal(byKey.date_unknown.label, "Date unknown (SubmitHub doesn't give a pitch date)");
  assert.deepEqual(byKey.date_unknown.titles, ['Undated Song']);
  assert.equal(byKey.under_30.count, 1);
});

test('hermetic fix 5: goals off pace from real rows; windows are Central days, never ISO instants', () => {
  const { db } = seedPosts();
  const b = B.loadWeeklyBrief(db, { accountId: ACC, now: NOW });
  const off = b.needsYou.goalsOffPace;
  assert.deepEqual(off.map((g) => g.id), ['g-behind']);
  assert.equal(off[0].progress.windowEnd, '2026-09-25');
  assert.equal(off[0].progress.windowStart, '2026-09-19');
  assert.equal(off[0].progress.matched, 1);
  assert.equal(off[0].text, 'Post 5 times a week: 1 of 5 (Sep 19–25), behind pace');
  assert.deepEqual(off[0].door, { route: 'goals', params: { goalId: 'g-behind' }, label: 'Open the goal' });
  const all = b.notesGoals.goals;
  assert.equal(all.length, 2);
  for (const g of all) assert.match(g.windowEnd, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(all.find((g) => g.id === 'g-ok').status, 'achieved');
  assert.equal(b.needsYou.emptyFooter, null);
});
