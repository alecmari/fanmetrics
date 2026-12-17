'use strict';

// opt-w1f-u1f-summary-approx.test.js — optimize-16 w1f fix round (2026-09-25).
// Item 4 on a RUNNING path. The one-page summary (screens/explore/report/
// summary.js — the Report's summary view, its PDF export and Meeting prep)
// prints each connection's follower change first → last over the report
// period. Elias Thorne's TikTok over a 160-day report (to Sep 21 2026) runs from
// 88,300 on Apr 19 (NULL source: untagged, display-rounded) to 'exact' 87,479:
// before this fix it printed an exact "−821" with no mark, because the old
// test only looked at a stored 'rounded' tag. The change is now "≈ −821" and
// the row says "looks rounded". Stored values are never changed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const S = () => import('file://' + path.resolve(__dirname, '..', 'renderer/social/screens/explore/report/summary.js'));
const { CLONE_DB } = require('./_clone-fixture.cjs');
const DB = process.env.SA_CLONE_DB || CLONE_DB;
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';

// Real clone readings (daily_snapshots, Elias Thorne, platform_key 'tiktok'),
// cut down: the first reading of a 160-day report and exact readings after.
const TIKTOK_160 = [
  ['2026-04-19', 88300, null], ['2026-04-21', 88200, null], ['2026-04-27', 88200, 'unknown'],
  ['2026-05-12', 88100, null], ['2026-05-25', 88000, 'exact'], ['2026-05-31', 87995, 'exact'],
  ['2026-06-01', 87981, 'exact'], ['2026-09-14', 87339, 'exact'], ['2026-09-21', 87479, 'exact'],
].map(([date, value, source]) => ({ date, value, source }));
const EXACT_ONLY = TIKTOK_160.filter((p) => p.source === 'exact');

function doc(points, { days = 160, instagram = null } = {}) {
  const platforms = [{ platformKey: 'tiktok', basePlatform: 'tiktok', label: 'TikTok', followerSeries: { points } }];
  if (instagram) platforms.push({ platformKey: 'instagram', basePlatform: 'instagram', label: 'Instagram', followerSeries: { points: instagram } });
  return {
    ok: true,
    generatedAt: '2026-09-25T12:00:00Z',
    cover: { artistName: 'Elias Thorne', windowDays: days, datasetClock: '2026-09-21T12:00:00Z' },
    sections: [{
      sectionId: 'streaming.totals-trends', status: 'ok', label: 'Totals & trends', honesty: { limits: [] },
      blocks: [{ kind: 'multi-line-chart', title: 'Followers by connection', data: { platforms } }],
    }],
  };
}

test('a change that starts on an untagged display-rounded reading is ≈ and says "looks rounded"', async () => {
  const s = await S();
  const before = JSON.stringify(TIKTOK_160);
  const m = s.buildSummaryModel(doc(TIKTOK_160));
  const tt = m.followers.find((f) => f.key === 'tiktok');
  assert.equal(tt.delta, 87479 - 88300, 'the arithmetic is unchanged');
  assert.equal(tt.approx, true);
  assert.equal(tt.sourceChanged, false, 'NULL → exact is one family; this was the unmarked case');
  const html = s.renderSummaryPage(m);
  assert.match(html, /≈ −821 <span class="rsum-pct">−1%<\/span>/, 'the change prints ≈ once, with a whole percent');
  assert.match(html, /looks rounded/);
  assert.ok(!/>−821</.test(html), 'never an unmarked exact −821');
  assert.equal(JSON.stringify(TIKTOK_160), before, 'stored readings are not mutated');
});

test('exact readings on both ends: no mark, and the old words stand', async () => {
  const s = await S();
  const m = s.buildSummaryModel(doc(EXACT_ONLY));
  const tt = m.followers.find((f) => f.key === 'tiktok');
  assert.equal(tt.approx, false);
  const html = s.renderSummaryPage(m);
  assert.ok(!html.includes('looks rounded'));
  assert.ok(!html.includes('≈'));
});

test('a series with no exact evidence off the step is never marked (the rule needs evidence)', async () => {
  const s = await S();
  const allRound = TIKTOK_160.map((p) => ({ ...p, value: Math.round(p.value / 100) * 100, source: null }));
  const tt = s.buildSummaryModel(doc(allRound)).followers.find((f) => f.key === 'tiktok');
  assert.equal(tt.approx, false);
});

test('an approximate gain keeps its ≈ in the "Largest follower gain" tile and in Top moves', async () => {
  const s = await S();
  // Elias Thorne's TikTok rose 68,000 ('unknown') → 88,300 (NULL) → exact; a
  // rising slice with a NULL-source start shows the tile path.
  const rising = [
    { date: '2026-02-09', value: 88100, source: null }, { date: '2026-05-31', value: 87995, source: 'exact' },
    { date: '2026-09-21', value: 88479, source: 'exact' },
  ];
  const m = s.buildSummaryModel(doc(rising));
  const fig = m.figures.find((f) => f.id === 'followers');
  assert.equal(fig.value, '≈ +379');
  assert.match(fig.sub, /looks rounded/);
  assert.match(fig.sub, /^TikTok · [+−]?\d+% · looks rounded$/, 'an approximate percent prints whole; its ≈ is on the value');
  const html = s.renderSummaryPage(m);
  assert.match(html, /rsum-move-v">≈ \+379 followers/);
});

test('clone DB: the 160-day TikTok series the report reads is marked ≈ from its first reading', { skip: !fs.existsSync(DB) && 'clone DB not present' }, async () => {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(DB, { readOnly: true });
  // The trends read model's followerSeries shape: { date, value, source }
  // (followers_source straight through). 160 days back from Sep 21 2026.
  const pts = db.prepare(`SELECT snapshot_date AS date, followers AS value, followers_source AS source
    FROM daily_snapshots WHERE account_id = ? AND platform_key = 'tiktok' AND followers IS NOT NULL
      AND snapshot_date >= '2026-04-14' AND snapshot_date <= '2026-09-21' ORDER BY snapshot_date`).all(MAX)
    .map((r) => ({ ...r }));
  db.close();
  assert.equal(pts[0].date, '2026-04-19');
  assert.equal(pts[0].source, null);
  const s = await S();
  const tt = s.buildSummaryModel(doc(pts)).followers.find((f) => f.key === 'tiktok');
  assert.equal(tt.delta, 87479 - 88300);
  assert.equal(tt.approx, true);
  assert.equal(tt.sourceChanged, false);
});

// 2026-09-25 optimize-16 w1f integration round: the ≈ evidence is the FULL
// stored series. A report period that ends before the first exact reading
// (Apr 19 → May 12, all untagged) holds no exact reading of its own; the
// composition's full-history evidence ({ offSteps }, passport.js
// approxEvidence) still marks it.
test('a period that ends before the first exact reading is ≈ from the full-series evidence', async () => {
  const s = await S();
  const { approxEvidence } = await import('file://' + path.resolve(__dirname, '..', 'renderer/social/adapters/_shared/passport.js'));
  const early = TIKTOK_160.filter((p) => p.date <= '2026-05-12' && p.source !== 'unknown');
  const d = doc(early, { days: 30 });
  const bare = s.buildSummaryModel(d).followers.find((f) => f.key === 'tiktok');
  assert.equal(bare.approx, false, 'the window alone carries no evidence');
  for (const where of ['series', 'platform', 'history']) {
    const dd = doc(early, { days: 30 });
    const p = dd.sections[0].blocks[0].data.platforms[0];
    if (where === 'series') p.followerSeries.evidence = approxEvidence(TIKTOK_160);
    if (where === 'platform') p.evidence = approxEvidence(TIKTOK_160);
    if (where === 'history') p.followerSeries.history = TIKTOK_160;
    const row = s.buildSummaryModel(dd).followers.find((f) => f.key === 'tiktok');
    assert.equal(row.delta, 88100 - 88300);
    assert.equal(row.approx, true, 'marked from the full-series evidence on the ' + where);
  }
});
