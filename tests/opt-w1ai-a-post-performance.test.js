'use strict';

// optimize-16 w1ai integrator A (2026-09-25) — the post "vs usual" rule after
// the orchestrator's rulings on the w1a verifier findings.
//
//  (a) the principled rule stays: a day-only date gets its ±1 day, so the
//      Facebook Voice upload is 485× (8 peers, median 1,015.5), not the
//      mock's 357×;
//  (b) the printed multiplier is a whole number under 1,000 ("485×"), two
//      significant figures under 10, "<0.01×" under 0.01, and the format
//      kernel's compact ladder from 1,000 — one formatter for the chip, its
//      words, the display line, the compact line and bestText;
//  (c) a group exposes the LEAD upload (largest single-platform figure; it
//      heads the card) and BEST VS USUAL (highest same-age ratio) as two
//      fields;
//  (d) ratioText is passport-format fmtRatio exactly, "<0.01×" included;
//  (e) the report's "Top posts & outliers" ranks, counts and prints with this
//      one rule.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-w1ai-a-perf-'));
function stubCacheEntry(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional dep not installed */ }
}
stubCacheEntry('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
stubCacheEntry('electron', { app: { getPath: () => TEST_BASE, getVersion: () => '0.0.0', isPackaged: false } });

const pp = require('../electron/v2/read-models/presentation/post-performance');
const { multiplierText, ratioText, postPerformance, groupPerformance, loadPostPerformance, BASIS, PERF_RULE } = pp;
const { rankByUsual } = require('../electron/v2/report/outlier-rule');
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { composeReport } = require('../electron/v2/report/compose');

let _n = 0;
function freshDb() {
  closeDatabase();
  _n += 1;
  bootstrap(path.join(TEST_BASE, `p-${_n}.sqlite`));
  return getDb();
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const THIN = ' ';
const { CLONE_DB } = require('./_clone-fixture.cjs');
const CLONE = CLONE_DB;
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const VOICE = [1631, 1644, 1646, 1651];
const hasClone = fs.existsSync(CLONE);

// ── (b) and (d): the two formatters ────────────────────────────────────────

test('(b) multiplierText: whole under 1,000, 2 s.f. under 10, <0.01×, compact from 1,000', () => {
  const cases = [
    [0, '0×'], [1e-9, '<0.01×'], [0.0099, '<0.01×'], [0.0123, '0.012×'], [0.3, '0.30×'], [0.47, '0.47×'],
    [1, '1.0×'], [1.6, '1.6×'], [1.96, '2.0×'], [9.27, '9.3×'], [9.96, '10×'], [34.55, '35×'],
    [217.49, '217×'], [357.0, '357×'], [485.11, '485×'], [999.4, '999×'], [999.6, '1K×'],
    [1234.5, '1.2K×'], [12345, '12.3K×'], [1e6, '1M×'],
  ];
  for (const [r, want] of cases) assert.equal(multiplierText(r), want, String(r));
  assert.equal(multiplierText(null), null);
  assert.equal(multiplierText(-1), null);
  for (const [r] of cases) assert.doesNotMatch(multiplierText(r), /e[-+]?\d/, 'never exponent notation');
});

test('(d) ratioText is passport-format fmtRatio exactly, including under 0.01', async () => {
  const { fmtRatio } = await import('../renderer/social/lib/passport-format.js');
  const values = [0, 1e-9, 1e-7, 0.005, 0.0099, 0.01, 0.0123, 0.08, 0.25, 0.3, 0.34, 0.47, 0.91, 1, 1.26,
    3, 9.27, 9.96, 34.55, 99.5, 217.49, 485.11, 999.6, 1234.5, 98765];
  for (const r of values) assert.equal(ratioText(r), fmtRatio(r), String(r));
  assert.equal(ratioText(1e-7), '<0.01×');
  assert.equal(ratioText(null), fmtRatio(null, { absent: null }));
});

// ── the words: one number everywhere, shares under 1 ───────────────────────

function fb(id, day, points, extra = {}) {
  return { id, platform: 'facebook', basePlatform: 'facebook', postType: 'video', publishedAt: `${day}T15:00:00Z`, points, ...extra };
}
function pt(day, views, likes = null) { return { capturedAt: `${day}T15:00:00Z`, views, likes }; }
const PEERS = [2, 3, 4, 5, 6].map((id, i) => fb(id, `2026-08-0${i + 1}`, [pt(`2026-08-${String(i + 8).padStart(2, '0')}`, 1000)]));
const withViews = (v) => postPerformance(fb(1, '2026-09-10', [pt('2026-09-17', v)]), [...PEERS]);

test('(b) the chip, its words, the display and the compact line carry the same number', () => {
  const r = withViews(485110);
  assert.equal(r.words.badge.text, '485×');
  assert.equal(r.words.badge.words, '485× usual');
  assert.equal(r.words.ratio, '485×');
  assert.equal(r.words.display, `485× usual (usual ≈${THIN}1,000 views at 7 days)`);
  assert.match(r.words.compact, /^485× · 5 videos, same age$/);
  const big = withViews(1234500);
  assert.equal(big.words.badge.text, '1.2K×');
  assert.equal(big.words.badge.words, '1.2K× usual');
});

test('words under 1: a share of usual, never "0×", never exponent notation', () => {
  assert.equal(withViews(300).words.badge.words, '30% of usual');
  assert.equal(withViews(480).words.badge.words, 'about half of usual');
  // A tiny ratio (views: 5 against a usual of 1,000,000).
  const tinyPeers = [2, 3, 4, 5, 6].map((id, i) => fb(id, `2026-08-0${i + 1}`, [pt(`2026-08-${String(i + 8).padStart(2, '0')}`, 1_000_000)]));
  const tiny = postPerformance(fb(1, '2026-09-10', [pt('2026-09-17', 5)]), tinyPeers);
  assert.equal(tiny.words.badge.text, '<0.01×');
  assert.equal(tiny.words.badge.words, 'under 1% of usual');
  assert.doesNotMatch(tiny.words.display, /e-\d/);
  // Likes at 0 against a positive usual (Instagram photos, clone posts 578 …).
  const photo = (id, day, likes) => ({ id, platform: 'instagram', basePlatform: 'instagram', postType: 'image', publishedAt: `${day}T15:00:00Z`, points: [pt(day, null, likes)] });
  const lp = [2, 3, 4, 5, 6].map((id, i) => ({ ...photo(id, `2026-08-0${i + 1}`, 50), points: [pt(`2026-08-${String(i + 8).padStart(2, '0')}`, null, 50)] }));
  const zero = postPerformance({ ...photo(1, '2026-09-10', 0), points: [pt('2026-09-17', null, 0)] }, lp);
  assert.equal(zero.ratio, 0);
  assert.equal(zero.words.badge.text, '0×');
  assert.equal(zero.words.badge.words, '0% of usual');
  assert.doesNotMatch(zero.words.display, /^0× usual/);
});

// ── (c) lead upload vs best vs usual ───────────────────────────────────────

test('(c) the lead is the largest single-platform figure; best is the highest same-age ratio; both exposed', () => {
  const r = (postId, basePlatform, value, ratio, basis, publishedAt, metricKey = 'views') => ({
    postId, basePlatform, basis, ratio,
    metric: { key: metricKey },
    figure: value == null ? null : { value },
    publish: pp.publishInfo(publishedAt),
    words: { badge: { text: ratio == null ? null : multiplierText(ratio) } },
  });
  const a = r(1, 'facebook', 492630, 485.1, BASIS.SAME_AGE, '2026-09-14T05:00:00.000Z');
  const b = r(2, 'instagram', 4221780, 217.49, BASIS.AGES_DIFFER, '2026-09-15T18:06:30.000Z');
  const c = r(3, 'tiktok', 69274, 34.6, BASIS.SAME_AGE, '2026-09-19T19:27:06.000Z');
  const g = groupPerformance([c, a, b]);
  assert.equal(g.lead.postId, 2, 'largest figure heads the card');
  assert.equal(g.badge, b.words.badge, 'the badge is the lead\'s own');
  assert.equal(g.leadBadge, b.words.badge);
  assert.equal(g.best.postId, 1);
  assert.equal(g.bestBadge, a.words.badge);
  assert.equal(g.bestText, 'best: Facebook 485×');
  assert.equal(g.first.postId, 1, 'earliest published');
  assert.deepEqual(g.uploads.map((u) => u.postId), [2, 1, 3]);
  // The lead is the best: nothing more to say.
  assert.equal(groupPerformance([a, c]).bestText, null);
  // No views anywhere: likes decide; ties go to the earliest published.
  const p1 = r(7, 'instagram', 80, null, BASIS.NONE, '2026-09-02T15:00:00.000Z', 'likes');
  const p2 = r(8, 'facebook', 80, null, BASIS.NONE, '2026-09-01T15:00:00.000Z', 'likes');
  assert.equal(groupPerformance([p1, p2]).lead.postId, 8);
  // Views beat likes even when the likes number is bigger.
  const likesBig = r(9, 'instagram', 999999, null, BASIS.NONE, '2026-09-01T15:00:00.000Z', 'likes');
  assert.equal(groupPerformance([likesBig, c]).lead.postId, 3);
  // No figure at all: the earliest published.
  const nf = r(10, 'youtube', null, null, BASIS.NONE, '2026-09-03T15:00:00.000Z');
  const nf2 = r(11, 'tiktok', null, null, BASIS.NONE, '2026-09-02T15:00:00.000Z');
  assert.equal(groupPerformance([nf, nf2]).lead.postId, 11);
  assert.equal(groupPerformance([]).lead, null);
});

test('(a)+(c) on the clone: Voice heads with Instagram (≈ 217×), best vs usual is Facebook 485× over 8 peers', { skip: !hasClone && 'clone not present' }, () => {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(CLONE, { readOnly: true });
  try {
    const vm = loadPostPerformance(db, MAX, { postIds: VOICE, asOf: '2026-09-21' });
    const byId = Object.fromEntries(vm.results.map((r) => [r.postId, r]));
    const fbR = byId[1631];
    assert.equal(PERF_RULE.impreciseExtraDays, 1, 'ruling (a): the ±1 day for day-only dates stays');
    assert.equal(fbR.basis, BASIS.SAME_AGE);
    assert.equal(fbR.baseline.n, 8);
    assert.equal(fbR.baseline.median, 1015.5);
    assert.equal(Number(fbR.ratio.toFixed(1)), 485.1);
    assert.equal(fbR.words.badge.text, '485×');
    assert.equal(fbR.words.display, `485× usual (usual ≈${THIN}1,016 views at 7 days)`);
    const g = groupPerformance(vm.results);
    assert.equal(g.lead.postId, 1651);
    assert.equal(g.lead.figure.value, 4221780);
    assert.equal(g.badge.text, `≈${THIN}217×`);
    assert.equal(g.badge.label, 'ages differ');
    assert.equal(g.best.postId, 1631);
    assert.equal(g.bestText, 'best: Facebook 485×');
    assert.equal(g.first.postId, 1631);
  } finally {
    db.close();
  }
});

// ── (e) the report reads the one rule ──────────────────────────────────────

const ACCT = 'w1ai-a-artist';
function seedFacebookVideos(db) {
  const ts = '2026-09-21T00:00:00.000Z';
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run(ACCT, 'Report Artist', ts, ts);
  const post = db.prepare(`INSERT INTO posts (id, account_id, platform_key, base_platform, external_post_id, canonical_key,
      post_type, caption, published_at, indexed_at, payload_json) VALUES (?,?,?,?,?,?,?,?,?,?, '{}')`);
  const point = db.prepare(`INSERT INTO post_metric_points (post_id, account_id, captured_at, views, likes)
      VALUES (?,?,?,?,?)`);
  // Five peers, 100–500 views at 7 days, then 90,000 each by Sep 20: the old
  // latest-over-latest multiple and the same-age rule disagree about the target.
  for (let i = 0; i < 5; i += 1) {
    const id = 11 + i;
    const day = `2026-08-0${i + 1}`;
    post.run(id, ACCT, 'facebook', 'facebook', `x${id}`, `k${id}`, 'video', `peer ${id}`, `${day}T15:00:00.000Z`, ts);
    point.run(id, ACCT, `2026-08-${String(i + 8).padStart(2, '0')}T15:00:00.000Z`, 100 * (i + 1), 1);
    point.run(id, ACCT, '2026-09-20T15:00:00.000Z', 90000, 1);
  }
  post.run(1, ACCT, 'facebook', 'facebook', 'x1', 'k1', 'video', 'the target', '2026-09-10T15:00:00.000Z', ts);
  point.run(1, ACCT, '2026-09-17T15:00:00.000Z', 10000, 1);
}

test('(e) report top posts: ranked, counted and printed by the one rule (same age), not the old multiple', () => {
  const db = freshDb();
  seedFacebookVideos(db);
  const doc = composeReport({ accountId: ACCT, sections: [{ sectionId: 'content.top-posts', params: {} }], window: { days: 90 } });
  assert.ok(doc.ok, JSON.stringify(doc.refusal || {}));
  const s = doc.sections.find((x) => x.sectionId === 'content.top-posts');
  assert.equal(s.status, 'ok');
  const rows = s.blocks.find((b) => b.kind === 'post-table').data;
  assert.equal(rows[0].id, 1, 'the same-age outlier leads');
  assert.equal(rows[0].vsUsual.basis, BASIS.SAME_AGE);
  assert.equal(rows[0].typicalMultiple, 10000 / 300, 'the printed column is the rule\'s ratio');
  assert.equal(rows[0].vsUsual.text, '33×');
  assert.equal(rows[0].vsUsual.usual, `usual ≈${THIN}300 views at 7 days`);
  assert.ok(!('performance' in rows[0]), 'the full performance object stays out of the report');
  // The peers have no 90-day history before them: no baseline, printed blank.
  for (const r of rows.slice(1)) {
    assert.equal(r.vsUsual.basis, BASIS.NONE);
    assert.equal(r.typicalMultiple, null);
    assert.match(r.vsUsual.reasonText, /^No baseline/);
  }
  assert.equal(s.headline.figure, 1);
  assert.match(s.headline.sentence, /^1 of 1 post published in the last 90 days reached 2× or more/);
  assert.ok(s.honesty.methods.some((m) => /read at the same age where at least 5/.test(m)));
  assert.ok(s.honesty.methods.some((m) => m === '1 of the 1 measured post was compared at the same age; the rest against their peers’ latest figures.'));
});

test('(e) a non-default sort prints the same one-rule multiples', () => {
  const db = freshDb();
  seedFacebookVideos(db);
  const doc = composeReport({ accountId: ACCT, sections: [{ sectionId: 'content.top-posts', params: { metric: 'mostViews' } }], window: { days: 90 } });
  const s = doc.sections.find((x) => x.sectionId === 'content.top-posts');
  const rows = s.blocks.find((b) => b.kind === 'post-table').data;
  const target = rows.find((r) => r.id === 1);
  assert.ok(target, 'the target is printed');
  assert.equal(target.typicalMultiple, 10000 / 300);
  assert.equal(target.vsUsual.basis, BASIS.SAME_AGE);
});

test('(e) on a COPY of the clone: Elias\'s printed multiples are loadPostPerformance\'s, same age first', { skip: !hasClone && 'clone not present' }, async () => {
  const { DatabaseSync, backup } = require('node:sqlite');
  const dest = path.join(TEST_BASE, 'clone-report.sqlite');
  const src = new DatabaseSync(CLONE, { readOnly: true });
  await backup(src, dest);
  src.close();
  closeDatabase();
  bootstrap(dest);
  const doc = composeReport({ accountId: MAX, sections: [{ sectionId: 'content.top-posts', params: { topN: 50 } }], window: { days: 90 } });
  assert.ok(doc.ok);
  const s = doc.sections.find((x) => x.sectionId === 'content.top-posts');
  const rows = s.blocks.find((b) => b.kind === 'post-table').data;
  assert.ok(rows.length > 0);
  const end = s.headline.window && s.headline.window.end;
  const vm = loadPostPerformance(getDb(), MAX, { postIds: rows.map((r) => r.id), asOf: end });
  const byId = new Map(vm.results.map((r) => [r.postId, r]));
  for (const row of rows) {
    const r = byId.get(row.id);
    assert.ok(r, `post ${row.id} judged`);
    assert.equal(row.vsUsual.basis, r.basis, String(row.id));
    assert.equal(row.typicalMultiple, r.basis === BASIS.NONE ? null : r.ratio, String(row.id));
  }
  // Same age strictly before ages differ before none.
  const rank = { same_age: 0, ages_differ: 1, none: 2 };
  for (let i = 1; i < rows.length; i += 1) {
    assert.ok(rank[rows[i - 1].vsUsual.basis] <= rank[rows[i].vsUsual.basis], `row ${i} out of basis order`);
  }
  // And the order is rankByUsual's over the same performance.
  const reRanked = rankByUsual(rows.map((row) => ({ ...row, performance: byId.get(row.id) }))).map((p) => p.id);
  assert.deepEqual(rows.map((r) => r.id), reRanked);
  closeDatabase();
});
