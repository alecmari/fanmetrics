'use strict';

// U9 revision 2 (numbers-17, 2026-10-12): permanent tests for the round-2
// critic findings.
//   MEDIUM — id guard (exact timestamps) and signature merge (±3 calendar days)
//            drew the 3-day line differently: a 3.2-day gap was salted as a
//            different post, then merged straight back into the older row.
//   LOW    — backup check compared posts only.
//   LOW    — two salting formulas (seen-set vs guard).
// Plus: merges keep the earlier date; repair vs read-side double counting.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'u9-r3-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertPost, upsertMetricPoint } = require('../electron/v2/write-models/posts');
const {
  stableFbFallbackId, saltFbFallbackId, withinFbDupWindow, groupFbDuplicateRows, DUP_WINDOW_DAYS,
} = require('../electron/v2/db/helpers/fb-post-dedup');
const { _stableFbFallbackIdFor } = require('../src/scrapers/facebook');

let _n = 0;
function freshDb() {
  closeDatabase();
  _n++;
  bootstrap(path.join(TEST_BASE, `t-${_n}.sqlite`));
  upsertAccount({ id: 'c', name: 'C' });
  return getDb();
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const VENMO = 'Watch for free or support via Venmo @delia-marsh-12 — every bit helps us keep the livestream going';
const TIS = '‘Tis the season, following the sun — new single out everywhere this Friday, link in bio';

function sweep(acc, caption, isoDate, extra = {}) {
  const out = {};
  const id = _stableFbFallbackIdFor({ caption }, isoDate, new Set(), out);
  return upsertPost({
    accountId: acc, platformKey: 'facebook', basePlatform: 'facebook',
    post: { id, caption, date: isoDate, ...out, ...extra }, indexedAt: isoDate, contextScrapedAt: isoDate,
  });
}
const live = (acc = 'c') => getDb().prepare(
  'SELECT id, external_post_id, published_at, payload_json FROM posts WHERE account_id = ? AND deleted_at IS NULL ORDER BY published_at',
).all(acc);

// ── MEDIUM: one boundary rule ──────────────────────────────────────────────

test('critic r2 repro: 3.2-day gap → two rows, the older post keeps its date', () => {
  freshDb();
  const r1 = sweep('c', VENMO, '2026-09-30T05:00:00.000Z');
  const r2 = sweep('c', VENMO, '2026-10-03T10:00:00.000Z');
  const rows = live();
  assert.equal(rows.length, 2, JSON.stringify(rows));
  assert.notEqual(r1.id, r2.id);
  assert.ok(!r2.merged);
  assert.equal(rows[0].published_at, '2026-09-30T05:00:00.000Z');
  assert.equal(rows[1].published_at, '2026-10-03T10:00:00.000Z');
  // Re-sweeping each post lands on its own row; dates never flip.
  sweep('c', VENMO, '2026-09-30T05:00:00.000Z');
  sweep('c', VENMO, '2026-10-03T10:00:00.000Z');
  const again = live();
  assert.equal(again.length, 2);
  assert.deepEqual(again.map(r => r.published_at), rows.map(r => r.published_at));
});

test('boundary: every gap from 2.5 to 4.5 days agrees with withinFbDupWindow and groupFbDuplicateRows', () => {
  for (const hours of [60, 70, 72, 73, 76.8, 84, 96, 108]) {
    freshDb();
    const a = '2026-09-30T05:00:00.000Z';
    const b = new Date(Date.parse(a) + hours * 3600_000).toISOString();
    sweep('c', VENMO, a);
    sweep('c', VENMO, b);
    const rows = live();
    const same = withinFbDupWindow(a, b);
    assert.equal(rows.length, same ? 1 : 2, `gap ${hours}h: rows=${rows.length} expected same=${same}`);
    // The repair's grouping draws the line in the same place.
    const g = groupFbDuplicateRows([
      { id: 1, account_id: 'c', base_platform: 'facebook', external_post_id: 'fb_aaaaaaaaaaaa', caption: VENMO, published_at: a },
      { id: 2, account_id: 'c', base_platform: 'facebook', external_post_id: 'fb_bbbbbbbbbbbb', caption: VENMO, published_at: b },
    ]);
    assert.equal(g.length, same ? 1 : 0, `gap ${hours}h grouping`);
    if (same) assert.equal(rows[0].published_at, a, `gap ${hours}h: merge kept the earlier date`);
  }
});

test('withinFbDupWindow: exact timestamps, inclusive at 3 days, false on unparseable', () => {
  assert.equal(DUP_WINDOW_DAYS, 3);
  assert.equal(withinFbDupWindow('2026-10-01T00:00:00Z', '2026-10-04T00:00:00Z'), true);
  assert.equal(withinFbDupWindow('2026-10-01T00:00:00Z', '2026-10-04T00:00:01Z'), false);
  assert.equal(withinFbDupWindow(null, '2026-10-04T00:00:00Z'), false);
});

// ── Excellence: a drift merge never moves a post's date ────────────────────

test('drift merge keeps the EARLIER published_at whichever sweep comes first', () => {
  freshDb();
  sweep('c', TIS, '2026-10-01T16:00:31.000Z');
  const r = sweep('c', TIS, '2026-09-30T05:00:00.000Z');
  let rows = live();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].published_at, '2026-09-30T05:00:00.000Z');
  // A later sweep that resolves later does NOT drag it forward again.
  sweep('c', TIS, '2026-10-02T05:00:00.000Z');
  rows = live();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, r.id);
  assert.equal(rows[0].published_at, '2026-09-30T05:00:00.000Z');
});

test('drift merge between a synthetic and a real id keeps the earlier date and the real id', () => {
  freshDb();
  sweep('c', TIS, '2026-09-30T05:00:00.000Z');
  upsertPost({
    accountId: 'c', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'pfbid0abcDEF123', caption: TIS, date: '2026-10-01T10:00:00.000Z', url: 'https://www.facebook.com/x/posts/pfbid0abcDEF123' },
    indexedAt: '2026-10-02T00:00:00Z', contextScrapedAt: '2026-10-02T00:00:00Z',
  });
  const rows = live();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].external_post_id, 'pfbid0abcDEF123');
  assert.equal(rows[0].published_at, '2026-09-30T05:00:00.000Z');
});

// ── LOW: one salting formula ───────────────────────────────────────────────

test('seen-set salt equals the write-path guard salt and records fallbackIdBase', () => {
  const seen = new Set();
  const base = stableFbFallbackId({ caption: VENMO });
  const a = _stableFbFallbackIdFor({ caption: VENMO }, '2026-09-23T05:00:00.000Z', seen);
  const out = {};
  const b = _stableFbFallbackIdFor({ caption: VENMO, cover: 'https://x.fbcdn.net/v/1_n.jpg' }, '2026-09-30T05:00:00.000Z', seen, out);
  assert.equal(a, base);
  assert.equal(b, saltFbFallbackId(base, '2026-09-30T05:00:00.000Z'));
  assert.equal(out.fallbackIdBase, base);
  // Same caption AND same day in one extraction still gets a third, distinct id.
  const c = _stableFbFallbackIdFor({ caption: VENMO }, '2026-09-30T18:00:00.000Z', seen);
  assert.ok(![a, b].includes(c));
});

test('recurring caption salted by the seen-set in one sweep and by the guard in the next → one id per post', () => {
  freshDb();
  // Sweep 1: both posts visible in one extraction (seen-set salts the older one).
  const seen = new Set();
  const newer = '2026-09-30T05:00:00.000Z';
  const older = '2026-09-23T05:00:00.000Z';
  for (const d of [newer, older]) {
    const out = {};
    const id = _stableFbFallbackIdFor({ caption: VENMO }, d, seen, out);
    upsertPost({ accountId: 'c', platformKey: 'facebook', basePlatform: 'facebook', post: { id, caption: VENMO, date: d, ...out }, indexedAt: d, contextScrapedAt: d });
  }
  const before = live().map(r => r.external_post_id).sort();
  assert.equal(before.length, 2);
  // Sweep 2: only the older post is visible (its own seen-set → plain base id);
  // the guard salts it with the same formula and lands on the existing row.
  sweep('c', VENMO, older);
  const after = live();
  assert.equal(after.length, 2);
  assert.deepEqual(after.map(r => r.external_post_id).sort(), before);
});

// ── LOW: backup fingerprint covers appended points ────────────────────────

test('assertBackupMatches refuses a copy missing a newer metric point (posts unchanged)', async () => {
  const db = freshDb();
  const r = sweep('c', TIS, '2026-09-30T05:00:00.000Z');
  upsertMetricPoint({ postId: r.id, capturedAt: '2026-10-01T00:00:00Z', likes: 5 });
  const { assertBackupMatches } = await import('../scripts/fb-duplicate-posts-report.mjs');
  const bak = path.join(TEST_BASE, `bak-${_n}.sqlite`);
  db.exec(`VACUUM INTO '${bak.replace(/'/g, "''")}'`);
  assert.doesNotThrow(() => assertBackupMatches(db, bak));
  upsertMetricPoint({ postId: r.id, capturedAt: '2026-10-02T00:00:00Z', likes: 9 });
  assert.throws(() => assertBackupMatches(db, bak), /post_metric_points/);
});

// ── Read side: soft-deleted losers' leftover points are not counted ───────

test('after the repair, post history shows one post and ignores points left on the deleted loser', async () => {
  const db = freshDb();
  // Seed two stored duplicates directly (as the old drifting ids left them).
  const ins = db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, caption, published_at, indexed_at, payload_json)
    VALUES ('c','facebook','facebook',?,?,?,?,?,'{}')`);
  const a = Number(ins.run('fb_97cc88ff299b', 'facebook\u0000fb_97cc88ff299b', TIS, '2026-09-30T05:00:00.000Z', '2026-10-01T00:00:00Z').lastInsertRowid);
  const b = Number(ins.run('fb_ee4654cec388', 'facebook\u0000fb_ee4654cec388', TIS, '2026-10-01T16:00:31.000Z', '2026-10-02T00:00:00Z').lastInsertRowid);
  // Same capture landed on both rows (double counted), plus one point only on b.
  upsertMetricPoint({ postId: a, capturedAt: '2026-10-02T00:00:00Z', likes: 40 });
  upsertMetricPoint({ postId: b, capturedAt: '2026-10-02T00:00:00Z', likes: 40 });
  upsertMetricPoint({ postId: b, capturedAt: '2026-10-03T00:00:00Z', likes: 44 });
  const { buildFbDuplicateReport, applyFbDuplicateRepair } = await import('../scripts/fb-duplicate-posts-report.mjs');
  const rep = buildFbDuplicateReport(db, { accountId: 'c' });
  assert.equal(rep.groups, 1);
  const res = applyFbDuplicateRepair(db, rep, { now: '2026-10-12T20:00:00.000Z' });
  assert.equal(res.postsSoftDeleted, 1);
  assert.equal(res.pointsLeftOnLoser, 1);

  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
  const vm = loadPostHistory('c', { limit: 50, asOfDate: '2026-10-12' });
  assert.equal(vm.total, 1, JSON.stringify(vm.posts.map(p => p.id)));
  assert.equal(vm.posts.length, 1);
  // The loser's leftover point is on a deleted row; read models join on live posts only.
  const counted = db.prepare(`SELECT COUNT(*) AS n FROM post_metric_points m JOIN posts p ON p.id = m.post_id
    WHERE p.account_id = 'c' AND p.deleted_at IS NULL`).get().n;
  assert.equal(counted, 2);
});
