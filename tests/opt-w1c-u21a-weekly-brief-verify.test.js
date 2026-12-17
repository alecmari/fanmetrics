'use strict';

// tests/opt-w1c-u21a-weekly-brief-verify.test.js — optimize-16 wave 1c, unit
// 2.1a VERIFIER ROUND (2026-09-25). Pins the four findings of the independent
// verifier on electron/v2/read-models/weekly-brief-read-model.js:
//   1. A reader's masthead still counts the captures to do ("… · waiting on
//      N team captures"); a reader's captureNext is empty, the count is not.
//   2. §5.2 quiet week: "No unusual changes…" only when every source was
//      read; otherwise "Couldn't check {source}; the rest looks usual."
//   3. A clip is said once (§1.3 Q6, §10): a folded creative, and every upload
//      Content's suggestion row calls the same creative, is never also the
//      best-post card; the folded figure is the creative's lead upload with
//      its own chip, and "best: …" is never printed on Today. This week's
//      posts = posted inside the week, or posted the week before and first
//      read inside it ("posted Sep 12, before this week", never outranking
//      this week's subjects).
//   4. Rule W on per-week rate rows: "over N days" past 8 days, "(gap)" past 10.
// Clone checks are READ-ONLY (node:sqlite readOnly) and skip without the
// clone; hermetic fixtures are SYNTHETIC ("Fold Artist", round numbers).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const B = require('../electron/v2/read-models/weekly-brief-read-model.js');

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
const everyMove = (b) => b.cards.concat(b.alsoUnusual, b.moreUnusualList);

// ── 1 · the reader's masthead counts the captures ────────────────────────────

// 2026-09-25 optimize-16 w1c round 2 (orchestrator ruling): the masthead and
// the reader's sentence count EVERY capture-queue item (was: the writer's
// Capture next list, 1 for each artist). The pins below moved 1 → 4 (Elias)
// and 1 → 3 (Delia); tests/opt-w1c-u21a-weekly-brief-round2.test.js
// reconciles the totals with the queue and Coverage.
test('CLONE 1: Elias as a reader — "Waiting on 4 team captures: …" and the masthead says it too', { skip }, () => {
  const w = brief(MAX);
  const r = brief(MAX, { role: 'reader' });
  assert.equal(r.needsYou.captureNextReader, 'Waiting on 4 team captures: Apple Music, Pandora, SubmitHub and Daily Playlists.');
  assert.deepEqual(r.needsYou.captureNext, [], 'no Start actions for a reader');
  assert.equal(r.masthead.lead.captures, 4, 'was 0: the reader count read the empty captureNext');
  assert.ok(r.masthead.leadText.endsWith(' · waiting on 4 team captures'), r.masthead.leadText);
  assert.equal(r.masthead.leadText, `${w.masthead.lead.text.split(' · ').slice(0, 2).join(' · ')} · waiting on 4 team captures`);
  // Both roles count the same captures; only the words differ.
  assert.equal(w.masthead.lead.captures, r.masthead.lead.captures);
  assert.ok(w.masthead.leadText.endsWith(' · 4 captures to do'), w.masthead.leadText);
  assert.equal(w.masthead.lead.readerText, r.masthead.leadText);
});

test('CLONE 1: Delia as a reader — waiting on 3 team captures (Apple Music ×2, Daily Playlists)', { skip }, () => {
  const r = brief(DELIA, { role: 'reader' });
  assert.equal(r.needsYou.captureNextReader, 'Waiting on 3 team captures: Apple Music and Daily Playlists.');
  assert.ok(r.masthead.leadText.endsWith(' · waiting on 3 team captures'), r.masthead.leadText);
});

// ── 2 · the quiet-week caveat names what could not be read ───────────────────

test('CLONE 2: both artists have unread sources, so no brief may say "No unusual changes"; the caveat names them', { skip }, () => {
  const cases = [
    [MAX, ['Daily Playlists', 'SubmitHub', 'Spotify top tracks'],
      "Couldn't check Daily Playlists, SubmitHub and Spotify top tracks; the rest looks usual."],
    [DELIA, ['Daily Playlists', 'Spotify top tracks'],
      "Couldn't check Daily Playlists and Spotify top tracks; the rest looks usual."],
  ];
  for (const [id, names, text] of cases) {
    const b = brief(id);
    assert.deepEqual(b.steady.caveat.sources, names, id);
    assert.equal(b.steady.caveat.text, text, id);
    // Each named source is Missing or Stopped in Coverage and was last read before the week.
    for (const u of b.steady.unchecked) {
      assert.ok(u.grade === 'missing' || u.grade === 'stopped', `${u.name}: ${u.grade}`);
      const chip = b.coverage.all.find((c) => c.connections.some((k) => u.connections.includes(k)));
      assert.ok(chip && chip.grade === u.grade, u.name);
      assert.ok(!chip.date || chip.date < b.week.from, `${u.name} last read ${chip.date}`);
    }
    // A lane that read the week is never named ("Spotify top tracks" is the
    // stopped auto lane; Spotify for Artists read this week).
    assert.ok(!b.steady.caveat.sources.includes('Spotify for Artists'));
    assert.doesNotMatch(JSON.stringify(b), /No unusual changes/);
  }
});

const QUIET_SCHEMA = `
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

function seedQuiet({ staleTikTok }) {
  const db = new DatabaseSync(':memory:');
  db.exec(QUIET_SCHEMA);
  db.prepare("INSERT INTO accounts (id, name) VALUES ('acc-q', 'Quiet Artist')").run();
  const snap = db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, followers_source)
    VALUES ('acc-q', ?, ?, ?, ?, ?, 'exact')`);
  db.prepare("INSERT INTO account_platforms (account_id, platform_key, base_platform, username) VALUES ('acc-q', 'instagram', 'instagram', 'quiet')").run();
  let lvl = 5000;
  for (const d of mondays(13)) { lvl += 10; snap.run('instagram', 'instagram', d, `${d}T18:00:00.000Z`, lvl); }
  if (staleTikTok) {
    // A TikTok account whose collector last read on Aug 3: nothing this week.
    db.prepare("INSERT INTO account_platforms (account_id, platform_key, base_platform, username) VALUES ('acc-q', 'tiktok', 'tiktok', 'quiet')").run();
    let t = 9000;
    for (const d of mondays(6)) { t += 20; snap.run('tiktok', 'tiktok', d, `${d}T18:00:00.000Z`, t); }
  }
  return db;
}

test('hermetic 2: a quiet week with an unread source says "Couldn\'t check TikTok; the rest looks usual."', () => {
  const b = B.loadWeeklyBrief(seedQuiet({ staleTikTok: true }), { accountId: 'acc-q', now: NOW });
  assert.deepEqual(b.cards, []);
  assert.equal(b.steady.headline, 'Steady week');
  assert.equal(b.steady.quiet.text, "Couldn't check TikTok; the rest looks usual.");
  assert.equal(b.steady.quiet.allRead, false);
  assert.deepEqual(b.steady.quiet.unchecked, ['TikTok']);
  assert.doesNotMatch(JSON.stringify(b), /No unusual changes/);
  // Instagram's collector has no run on record (graded Missing), but its
  // follower count WAS read this week: it is checked, never named.
  assert.ok(!b.steady.unchecked.some((u) => u.name === 'Instagram'));
});

test('hermetic 2: with every source read, the quiet card keeps "No unusual changes …"', () => {
  const b = B.loadWeeklyBrief(seedQuiet({ staleTikTok: false }), { accountId: 'acc-q', now: NOW });
  assert.equal(b.steady.quiet.text, 'No unusual changes for Quiet Artist in the week ending Sep 21.');
  assert.equal(b.steady.quiet.allRead, true);
  assert.equal(b.steady.caveat, null);
});

// ── 3 · a clip is said once; this week's posts ───────────────────────────────

const VOICE = [1631, 1644, 1646, 1651]; // Elias's Voice/Dubré clip: FB, TikTok, YouTube, Instagram

test('CLONE 3: Elias\'s Voice clip appears once in What changed — folded into the Instagram card with the lead\'s ≈217× chip', { skip }, () => {
  const b = brief(MAX);
  const figures = [];
  for (const c of everyMove(b)) {
    if (c.kind === 'post' && VOICE.includes(c.post ? c.post.postId : Number(String(c.id).slice(5)))) figures.push(`${c.id} card`);
  }
  for (const c of b.cards) if (c.folded && VOICE.includes(c.folded.postId)) figures.push(`${c.id} fold`);
  assert.deepEqual(figures, ['audience:instagram fold'], 'was: post:1631 card (485×) AND the Instagram fold (≈217×)');
  const ig = b.cards.find((c) => c.id === 'audience:instagram');
  assert.equal(ig.folded.postId, 1651, 'the lead upload (the largest figure, 4,221,780 views)');
  assert.equal(ig.folded.leadPostId, 1651);
  assert.equal(ig.folded.namedPostId, 1651);
  assert.equal(ig.folded.badge.text, '≈ 217×');
  // "best: Facebook 485×" is the post page's, never printed on Today.
  assert.doesNotMatch(JSON.stringify(b), /best: /);
  // The freed slot went to the next subject: the reaction video (136×), a different creative.
  assert.equal(b.cards.find((c) => c.kind === 'post').id, 'post:1648');
});

test('CLONE 3: no post card is from before the week unless it was first read inside it', { skip }, () => {
  for (const id of [MAX, DELIA]) {
    for (const c of everyMove(brief(id)).filter((x) => x.kind === 'post')) {
      const b = brief(id);
      if (c.beforeWeek) assert.match(c.headline || c.sentence, /, before this week,/);
      else assert.ok(c.post.publishedDay >= b.week.from, `${id} ${c.id} posted ${c.post.publishedDay}`);
    }
  }
});

const FOLD = 'acc-fold';
function seedFold({ inWeekPost = true, override = false } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(`${QUIET_SCHEMA}
    CREATE TABLE post_group_overrides (post_id INTEGER UNIQUE, account_id TEXT, group_id TEXT, source TEXT, undone_at TEXT);
  `);
  const ins = (table, row) => {
    const keys = Object.keys(row);
    db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map((k) => row[k]));
  };
  ins('accounts', { id: FOLD, name: 'Fold Artist' });
  const hops = [8, 12, 9, 11, 10, 7, 13, 10, 9, 11, 12];
  for (const pk of ['instagram', 'facebook', 'tiktok']) {
    ins('account_platforms', { account_id: FOLD, platform_key: pk, base_platform: pk, username: 'foldartist' });
    let lvl = 5000;
    mondays(13).forEach((d, i) => {
      // Instagram: steady, then +900 in the week to Sep 21 (a jump card).
      if (i > 0) lvl += (pk === 'instagram' && i === 12) ? 900 : hops[(i - 1) % hops.length];
      ins('daily_snapshots', { account_id: FOLD, platform_key: pk, base_platform: pk, snapshot_date: d, scraped_at: `${d}T18:00:00.000Z`, followers: lvl, followers_source: 'exact' });
    });
  }
  let id = 100;
  const at = (pub, days) => iso(Date.parse(pub) + days * DAY);
  const post = (pk, caption, pub, points) => {
    id += 1;
    ins('posts', { id, account_id: FOLD, platform_key: pk, base_platform: pk, post_type: 'video', caption, url: `https://example.test/${pk}/${id}`, published_at: pub });
    for (const [capturedAt, views] of points) ins('post_metric_points', { post_id: id, account_id: FOLD, captured_at: capturedAt, views, likes: 1 });
    return id;
  };
  // Five peers per account: 100 views at 2 days and at 15 days.
  for (const pk of ['instagram', 'facebook', 'tiktok']) {
    for (let k = 0; k < 5; k += 1) {
      const pub = iso(Date.parse('2026-08-01T12:00:00Z') + k * 3 * DAY);
      post(pk, `Peer clip ${pk} number ${k}`, pub, [[at(pub, 2), 100], [at(pub, 15), 100]]);
    }
  }
  const ids = {};
  // A · Instagram, Sep 16, named by the +900 card's timing note: 10×.
  ids.A = post('instagram', 'Big clip from the show tonight with friends', '2026-09-16T12:00:00.000Z', [[at('2026-09-16T12:00:00.000Z', 2), 1000]]);
  // B · Facebook, Sep 16, a caption that starts the same way: Content suggests
  //     it is the same creative as A. 30×.
  ids.B = post('facebook', 'Big clip from the show tonight with friends and family', '2026-09-16T14:00:00.000Z', [[at('2026-09-16T14:00:00.000Z', 2), 3000]]);
  // C · Facebook, Sep 17, its own creative: 5×.
  if (inWeekPost) ids.C = post('facebook', 'Tour dates announced for the autumn', '2026-09-17T12:00:00.000Z', [[at('2026-09-17T12:00:00.000Z', 2), 500]]);
  // D · TikTok, posted Sep 12 (the week before), first read Sep 16: 100× at 4 days.
  ids.D = post('tiktok', 'Behind the scenes at rehearsal', '2026-09-12T12:00:00.000Z', [[at('2026-09-12T12:00:00.000Z', 4), 10000]]);
  // E · TikTok, posted Sep 11 and already read Sep 13 (last week's news): 200× at 4 days.
  ids.E = post('tiktok', 'Studio day with the band', '2026-09-11T12:00:00.000Z', [[at('2026-09-11T12:00:00.000Z', 2), 8000], [at('2026-09-11T12:00:00.000Z', 4), 20000]]);
  // F · TikTok, posted Sep 1 (two weeks before), first read Sep 16: 200× at 15 days.
  ids.F = post('tiktok', 'An older clip found late', '2026-09-01T12:00:00.000Z', [['2026-09-16T12:00:00.000Z', 20000]]);
  if (override) {
    // The owner grouped A with a TikTok cut in Content (40×, the larger figure).
    ids.G = post('tiktok', 'Big clip from the show tonight, TikTok cut', '2026-09-16T13:00:00.000Z', [[at('2026-09-16T13:00:00.000Z', 2), 4000]]);
    ins('post_group_overrides', { post_id: ids.A, account_id: FOLD, group_id: 'mg-big', source: 'manual' });
    ins('post_group_overrides', { post_id: ids.G, account_id: FOLD, group_id: 'mg-big', source: 'manual' });
    // … and with a Jul 1 repost of the clip that has the largest figure of all.
    ids.H = post('facebook', 'Big clip (first time round)', '2026-07-01T12:00:00.000Z', [[at('2026-07-01T12:00:00.000Z', 2), 50000]]);
    ins('post_group_overrides', { post_id: ids.H, account_id: FOLD, group_id: 'mg-big', source: 'manual' });
  }
  return { db, ids };
}

test('hermetic 3: a folded clip frees its slot — the upload Content suggests is the same is never the best-post card', () => {
  const { db, ids } = seedFold();
  const b = B.loadWeeklyBrief(db, { accountId: FOLD, now: NOW });
  const ig = b.cards.find((c) => c.id === 'audience:instagram');
  assert.ok(ig && ig.jump);
  assert.equal(ig.folded.postId, ids.A);
  assert.equal(ig.folded.label, 'around the same time');
  assert.equal(ig.folded.badge.text, '10×');
  // B (30×) would rank first by ratio, but it is the same clip: it is said once.
  assert.ok(!everyMove(b).some((c) => c.id === `post:${ids.B}`));
  // The next subject takes the slot: C, this week's own post (5×) …
  const card = b.cards.find((c) => c.kind === 'post');
  assert.equal(card.id, `post:${ids.C}`);
  assert.equal(card.beforeWeek, false);
  assert.ok(card.headline.includes(', posted Sep 17, reached 500 views'), card.headline);
  // … ahead of D (100×), which was posted before the week: this week's posts come first.
  assert.ok(!everyMove(b).some((c) => c.id === `post:${ids.D}`));
});

test('hermetic 3: a post from the week before, first read this week, says so and never outranks this week\'s subjects', () => {
  const { db, ids } = seedFold({ inWeekPost: false });
  const b = B.loadWeeklyBrief(db, { accountId: FOLD, now: NOW });
  const card = everyMove(b).find((c) => c.kind === 'post');
  // D, not E (200×, already read on Sep 13) and not F (200×, posted Sep 1).
  assert.equal(card.id, `post:${ids.D}`);
  assert.equal(card.beforeWeek, true);
  assert.equal(card.post.beforeWeek, true);
  assert.ok(card.headline.includes('"Behind the scenes at rehearsal", posted Sep 12, before this week, reached 10,000 views by Sep 16, 100× usual'), card.headline);
  // Its distance (100× / 2 = 50) beats the Instagram jump's, yet it ranks after it.
  const ig = b.cards.find((c) => c.id === 'audience:instagram');
  assert.ok(card.distance > ig.distance, `${card.distance} > ${ig.distance}`);
  assert.ok(card.rank > ig.rank);
  for (const c of everyMove(b)) if (!c.beforeWeek) assert.ok(c.rank < card.rank, c.id);
  assert.ok(!everyMove(b).some((c) => c.id === `post:${ids.E}` || c.id === `post:${ids.F}`));
});

test('hermetic 3: the folded figure is the creative\'s LEAD upload with its own chip; its group-mates never become a card', () => {
  const { db, ids } = seedFold({ override: true });
  const b = B.loadWeeklyBrief(db, { accountId: FOLD, now: NOW });
  const ig = b.cards.find((c) => c.id === 'audience:instagram');
  // The timing note names A (Instagram); among the group's uploads posted
  // between the card's readings (Sep 14 → Sep 21) the lead is G (TikTok,
  // 4,000 views). H, the Jul 1 repost with 50,000 views, is the same creative
  // in Content but never "around the same time".
  assert.equal(ig.folded.namedPostId, ids.A);
  assert.equal(ig.folded.postId, ids.G);
  assert.equal(ig.folded.leadPostId, ids.G);
  assert.equal(ig.folded.platform, 'tiktok');
  assert.equal(ig.folded.badge.text, '40×');
  assert.equal(ig.folded.figure.value, 4000);
  assert.equal(ig.folded.uploads, 2);
  assert.notEqual(ig.folded.postId, ids.H);
  assert.equal(ig.folded.alsoOnText, 'Also posted on Instagram.');
  assert.ok(!everyMove(b).some((c) => [ids.A, ids.G, ids.H].some((x) => c.id === `post:${x}`)));
  // B is not in the owner's group, and Content suggests nothing for it (grouped
  // uploads are left out of suggestions): it is its own creative and may be the card.
  assert.equal(b.cards.find((c) => c.kind === 'post').id, `post:${ids.B}`);
  assert.doesNotMatch(JSON.stringify(b), /best: /);
});

// ── 4 · Rule W on per-week rate rows ─────────────────────────────────────────

test('CLONE 4: Delia\'s YouTube Music steady item and ledger row share one window (Sep 21 to Sep 25, +409)', { skip }, () => {
  // 2026-09-27 optimize-16: fixture refreshed after reboot (data through
  // Sep 27) added a Sep 25 reading for Delia's YouTube Music (same
  // cumulative total as Sep 24, 490,742); weekly-brief-read-model.js's
  // _streamService caps the streams series at the brief's clock (now, Sep
  // 25 here), so the basis extends by one more day to Sep 14 → Sep 25 (11
  // days, past the 10-day gap threshold); recomputed by SQL against
  // release_metric_points (488,933 on Sep 14 → 490,742 on Sep 25,
  // 1,809/11*7 ≈ 1,151 a week).
  const k = brief(DELIA);
  assert.equal(k.ledger.find((r) => r.key === 'youtubemusic_plays_week'), undefined, 'retired: the cumulative row is the one YouTube Music week number');
  assert.ok(k.ledger.find((r) => r.key === 'cumulative:youtubemusic'));
  const steady = k.steady.items.find((i) => i.key === 'streams:youtubemusic');
  // numbers-17 U5b rev 2: the steady item takes the SAME window as the ledger
  // row (the service's own newest reading and the one nearest 7 days before
  // it: Sep 21 to Sep 25, +409, about 716 a week), not the artist-wide hop.
  assert.ok(steady.text.startsWith('YouTube Music plays a week (81 songs): ≈ 716 a week · '), steady.text);
  const ytmRow = k.ledger.find((r) => r.key === 'cumulative:youtubemusic');
  assert.equal(ytmRow.gain.value, 409);
  assert.equal(steady.passport.compare.delta, 409);
  assert.equal(steady.passport.compare.from.date, '2026-09-21');
  assert.equal(steady.passport.compare.to.date, '2026-09-25');
  // Elias's Spotify figure is cumulative now: lifetime plus the gain over its own span.
  const m = brief(MAX).ledger.find((r) => r.key === 'cumulative:spotify');
  assert.match(m.gain.text, /^\+[\d,]+ streams over \d+ days$/);
  for (const b of [k, brief(MAX)]) {
    for (const r of b.ledger.filter((x) => x.kind === 'rate' && x.latest != null)) {
      const days = r.passport.period.days;
      assert.equal(/, over \d+ days/.test(r.latestText), days > 8, `${r.key}: ${r.latestText} (${days} days)`);
      assert.equal(/\(gap\)/.test(r.latestText), days > 10, r.key);
    }
  }
});

test('hermetic 4: a 12-day basis is "over 12 days (gap)"; a 9-day prior week names its span', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(QUIET_SCHEMA);
  db.prepare("INSERT INTO accounts (id, name) VALUES ('acc-r', 'Rate Artist')").run();
  db.prepare("INSERT INTO releases (id, account_id, title, release_date) VALUES ('rel-1', 'acc-r', 'Song One', '2025-01-01')").run();
  const days = mondays(9); // Jun 29 … Aug 24, +1,000 a week
  days.push('2026-09-02'); // 9 days later, +1,300
  days.push('2026-09-14'); // 12 days later, +1,800
  const adds = [0, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1300, 1800];
  let total = 50000;
  days.forEach((d, i) => {
    total += adds[i];
    db.prepare(`INSERT INTO release_metric_points (account_id, release_id, platform_key, captured_at, streams, source)
      VALUES ('acc-r', 'rel-1', 'spotify', ?, ?, 'exact')`).run(`${d}T18:00:00.000Z`, total);
  });
  const b = B.loadWeeklyBrief(db, { accountId: 'acc-r', now: NOW });
  // The ledger's streams rows are cumulative: lifetime headline, gain over the real span.
  const row = b.ledger.find((r) => r.key === 'cumulative:spotify');
  assert.equal(row.gain.value, 1800);
  assert.equal(row.gain.spanDays, 12);
  assert.equal(row.gain.text, '+1,800 streams over 12 days');
  assert.equal(row.gain.perWeekText, 'about +1,050 per 7 days');
  assert.equal(b.ledger.find((r) => r.key === 'spotify_plays_week'), undefined);
  const steady = b.steady.items.find((i) => i.key === 'streams:spotify');
  assert.ok(steady.text.includes('≈ 1,050 a week, over 12 days (gap)'), steady.text);
});
