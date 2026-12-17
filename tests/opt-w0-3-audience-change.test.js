'use strict';

// optimize-16 wave 0, unit 0.3 (2026-09-25) — the ONE audience-change primitive
// (electron/v2/read-models/presentation/audience-change.js), reach.js returning
// null for a missing reading, the dashboard Δ7d routed through the primitive,
// and the Workspace "reach" sum dropped (owner decision 10).
//
// Every fixture below is copied from the real (cloned) profile, read-only:
//   Delia Marsh spotify    — followers 4,699 → 4,716 (+17) while monthly
//                            listeners went 12,504 → 12,814 (+310), Aug 30 → Sep 20.
//   Elias Thorne facebook    — og_likes 13,520 (Sep 14) → exact 15,845 (Sep 21).
//   Elias Thorne instagram   — 27,951 (Sep 14) → 36,802 (Sep 21), NULL/exact tags
//                            interleaved in August.
//   Elias Thorne youtube_2   — 'unknown' 3,000 (May 18) → untagged 13,900 (May 28).
//   Both artists' apple    — Sep 19 rows with every audience column NULL.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const AC = require('../electron/v2/read-models/presentation/audience-change');
const { reachValue, reachReading } = require('../electron/v2/read-models/reach');

const pts = (rows) => rows.map(([date, value, source]) => (source === undefined
  ? { date, value } : { date, value, source }));

// ── real fixtures ────────────────────────────────────────────────────────────

const DELIA_SPOTIFY_FOLLOWERS = pts([
  ['2026-08-30', 4699, null], ['2026-09-07', 4703, null], ['2026-09-12', 4706, null],
  ['2026-09-13', 4708, null], ['2026-09-20', 4716, null],
]);
const DELIA_SPOTIFY_LISTENERS = pts([
  ['2026-08-30', 12504], ['2026-09-07', 12930], ['2026-09-12', 12991],
  ['2026-09-13', 12947], ['2026-09-20', 12814],
]);
const ELIAS_FACEBOOK = pts([
  ['2026-08-24', 13543, 'og_likes'], ['2026-08-25', 13540, 'og_likes'], ['2026-08-31', 13532, 'og_likes'],
  ['2026-09-08', 13521, 'og_likes'], ['2026-09-14', 13520, 'og_likes'], ['2026-09-21', 15845, 'exact'],
]);
const ELIAS_INSTAGRAM = pts([
  ['2026-08-10', 27885, null], ['2026-08-11', 27876, 'exact'], ['2026-08-13', 27900, 'exact'],
  ['2026-08-14', 27939, 'exact'], ['2026-08-18', 27944, null], ['2026-08-24', 27957, 'exact'],
  ['2026-08-25', 27958, 'exact'], ['2026-08-31', 27950, 'exact'], ['2026-09-08', 27952, 'exact'],
  ['2026-09-14', 27951, 'exact'], ['2026-09-21', 36802, 'exact'],
]);
const MAX_YOUTUBE_2 = pts([
  ['2026-05-04', 3000, 'unknown'], ['2026-05-11', 3000, 'unknown'], ['2026-05-18', 3000, 'unknown'],
  ['2026-05-28', 13900, null], ['2026-05-29', 13900, null], ['2026-05-31', 14100, null],
  ['2026-06-01', 14100, null],
]);

// ── the named measure ───────────────────────────────────────────────────────

test('w0-3 · Delia Spotify: followers moved +17; the +310 is MONTHLY LISTENERS and is named so', () => {
  const f = AC.audienceChange(DELIA_SPOTIFY_FOLLOWERS, { measure: 'followers' });
  assert.equal(f.ok, true);
  assert.equal(f.change, 17);
  assert.equal(f.noun, 'followers');
  assert.deepEqual([f.from.date, f.to.date], ['2026-08-30', '2026-09-20']);

  const l = AC.audienceChange(DELIA_SPOTIFY_LISTENERS, { measure: 'monthly_listeners' });
  assert.equal(l.change, 310);
  assert.equal(l.measure, 'monthly_listeners');
  assert.equal(l.noun, 'monthly listeners');
  assert.notEqual(l.noun, 'followers');
  // A listener gauge carries no provenance: its points report no source.
  assert.equal(Object.prototype.hasOwnProperty.call(l.to, 'source'), false);
});

test('w0-3 · measureFor names subscribers on YouTube, followers elsewhere, listeners on request', () => {
  assert.equal(AC.measureFor('youtube'), 'subscribers');
  assert.equal(AC.measureFor('youtube_2'), 'subscribers');
  assert.equal(AC.measureFor('youtubemusic'), 'subscribers');
  assert.equal(AC.measureFor('instagram'), 'followers');
  assert.equal(AC.measureFor('spotify'), 'followers');
  assert.equal(AC.measureFor('spotify', 'listener'), 'monthly_listeners');
  assert.equal(AC.measureNoun('followers', 1), 'follower');
  assert.equal(AC.measureNoun('monthly_listeners', -3), 'monthly listeners');
});

// ── exact same-source matching ──────────────────────────────────────────────

test('w0-3 · Elias Facebook og_likes → exact never reads as +2,325 (7d) or +2,302 (30d)', () => {
  const seven = AC.audienceChange(ELIAS_FACEBOOK, { measure: 'followers', windowDays: 7, baseline: 'at-or-before' });
  assert.equal(seven.ok, false);
  assert.equal(seven.change, null);
  assert.equal(seven.reason, 'source-changed');
  assert.equal(seven.sourceChanged, true);

  const thirty = AC.audienceChange(ELIAS_FACEBOOK, { measure: 'followers', windowDays: 30 });
  assert.equal(thirty.ok, false);
  assert.equal(thirty.change, null);
  assert.equal(thirty.reason, 'source-changed');

  const since = AC.audienceChange(ELIAS_FACEBOOK, { measure: 'followers' });
  assert.notEqual(since.change, 2325);
  assert.notEqual(since.change, 2302);
  assert.equal(since.ok, false);
});

test("w0-3 · the legacy 'unknown' label stays its own source: youtube_2 3,000 → 13,900 is not growth", () => {
  const ch = AC.audienceChange(MAX_YOUTUBE_2, { measure: 'subscribers' });
  assert.equal(ch.ok, true);
  assert.equal(ch.from.date, '2026-05-28');
  assert.equal(ch.change, 200); // 13,900 → 14,100, untagged run only
  assert.equal(ch.sourceChanged, true);
  assert.notEqual(ch.change, 11100);
});

test('w0-3 · a null source is ONE untagged source — never read as "rounded"', () => {
  // The old dashboard rank rule read NULL as 'rounded', so a rounded prior and
  // an untagged latest differenced; exact matching refuses.
  const ch = AC.audienceChange(pts([
    ['2026-04-01', 13000, 'rounded'], ['2026-04-08', 13480, null],
  ]), { measure: 'followers', windowDays: 7, baseline: 'at-or-before' });
  assert.equal(ch.ok, false);
  assert.equal(ch.reason, 'source-changed');
  // '' and a non-string are the same untagged source as null.
  assert.equal(AC.sourceKey({ source: '' }), null);
  assert.equal(AC.sourceKey({ source: 7 }), null);
  assert.equal(AC.sourceKey({ source: null }), null);
  assert.equal(AC.sourceKey({ value: 1 }), undefined);
  assert.equal(AC.sourceKey({ source: 'unknown' }), 'unknown');
});

// ── missing stays missing ───────────────────────────────────────────────────

test('w0-3 · a missing reading is dropped, never read as 0', () => {
  const ch = AC.audienceChange(pts([
    ['2026-09-06', null], ['2026-09-12', ''], ['2026-09-19', undefined],
  ]), { measure: 'monthly_listeners' });
  assert.equal(ch.ok, false);
  assert.equal(ch.reason, 'no-readings');
  assert.equal(ch.to, null);
  assert.equal(ch.change, null);

  const gap = AC.audienceChange(pts([
    ['2026-09-06', 100], ['2026-09-12', null], ['2026-09-19', 104],
  ]), { measure: 'followers' });
  assert.equal(gap.change, 4);
  assert.deepEqual(gap.points.map((p) => p.value), [100, 104]);
});

test('w0-3 · reachValue returns null (not 0) for a row with no usable metric; reachReading names the measure', () => {
  // Both artists' Apple rows of 2026-09-19: every audience column NULL.
  assert.equal(reachValue('apple', null, null, null), null);
  assert.equal(reachReading('apple', null, null, null), null);
  assert.equal(reachValue('instagram', null, null, null), null);
  assert.deepEqual(reachReading('spotify', 4716, 12814, 12814), { value: 12814, measure: 'monthly_listeners' });
  assert.deepEqual(reachReading('pandora', null, null, 2), { value: 2, measure: 'listeners' });
  assert.deepEqual(reachReading('youtube_2', 14400, null, null), { value: 14400, measure: 'subscribers' });
  assert.deepEqual(reachReading('instagram', 0, null, null), { value: 0, measure: 'followers' });
});

// ── windows and the step ────────────────────────────────────────────────────

test('w0-3 · Elias Instagram: one jump, one story — the step is flagged in every window', () => {
  const seven = AC.audienceChange(ELIAS_INSTAGRAM, { measure: 'followers', windowDays: 7, baseline: 'at-or-before' });
  assert.equal(seven.change, 8851);
  assert.deepEqual([seven.from.date, seven.to.date], ['2026-09-14', '2026-09-21']);
  assert.equal(seven.step, null, 'a one-week window is its own step');

  const thirty = AC.audienceChange(ELIAS_INSTAGRAM, { measure: 'followers', windowDays: 30 });
  assert.equal(thirty.change, 8845);
  assert.equal(thirty.from.date, '2026-08-24');
  assert.ok(thirty.step, 'most of the 30-day change landed in one week');
  assert.equal(thirty.step.change, 8851);
  assert.deepEqual([thirty.step.fromDate, thirty.step.toDate], ['2026-09-14', '2026-09-21']);

  const since = AC.audienceChange(ELIAS_INSTAGRAM, { measure: 'followers' });
  // 2026-09-25 optimize-16 w0bi: source FAMILY rule (orchestrator decision;
  // DATA-BLUEPRINT F1 "stamping began is not a source change"): the untagged
  // Aug 10 / Aug 18 readings are the same instrument as the 'exact' ones, so
  // they count, and nothing was left out.
  assert.equal(since.from.date, '2026-08-10');
  assert.equal(since.change, 8917);
  assert.equal(since.sourceChanged, false, 'untagged and exact are one family');
  assert.equal(since.step.change, 8851);
});

test('w0-3 · steady growth is not a step; a sub-1% wobble is not a step', () => {
  const steady = AC.audienceChange(pts([
    ['2026-08-01', 1000, 'exact'], ['2026-08-08', 1010, 'exact'], ['2026-08-15', 1020, 'exact'],
    ['2026-08-22', 1030, 'exact'], ['2026-08-29', 1040, 'exact'],
  ]), { measure: 'followers' });
  assert.equal(steady.change, 40);
  assert.equal(steady.step, null);

  const wobble = AC.audienceChange(pts([
    ['2026-08-01', 5341, 'exact'], ['2026-08-08', 5342, 'exact'], ['2026-08-15', 5348, 'exact'],
    ['2026-08-22', 5349, 'exact'],
  ]), { measure: 'followers' });
  assert.equal(wobble.step, null, '+6 on 5,341 is under 1% — not called a step');
});

test('w0-3 · at-or-before with no reading old enough says no-baseline; endDate caps (as-of)', () => {
  const short = AC.audienceChange(pts([['2026-09-18', 10, 'exact'], ['2026-09-21', 12, 'exact']]),
    { measure: 'followers', windowDays: 7, baseline: 'at-or-before' });
  assert.equal(short.ok, false);
  assert.equal(short.reason, 'no-baseline');

  const asOf = AC.audienceChange(ELIAS_INSTAGRAM, { measure: 'followers', windowDays: 7, baseline: 'at-or-before', endDate: '2026-09-20' });
  assert.equal(asOf.to.date, '2026-09-14');
  // Newest same-source reading at or before Sep 14 − 7 days (Sep 7) is Aug 31.
  assert.equal(asOf.from.date, '2026-08-31');
  assert.equal(asOf.change, 1);
});

// ── the dashboard (and so the menu bar) on a seeded DB ─────────────────────

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'w03-dash-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* ok */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');

const NOW = '2026-09-24T12:00:00.000Z';
let _n = 0;
function freshDb() {
  closeDatabase();
  _n += 1;
  bootstrap(path.join(TEST_BASE, `w03-${_n}.sqlite`));
  return getDb();
}
function seedAccount(db, id, name) {
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run(id, name, NOW, NOW);
}
function seedPlatform(db, accountId, platformKey, base) {
  db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, created_at, updated_at)
              VALUES (?,?,?,1,?,?)`).run(accountId, platformKey, base, NOW, NOW);
}
function seedRow(db, accountId, platformKey, base, date, { f = null, ml = null, l = null, src = null } = {}) {
  db.prepare(`INSERT INTO daily_snapshots
      (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, monthly_listeners, listeners, followers_source, payload_json)
      VALUES (?,?,?,?,?,?,?,?,?,'{}')`)
    .run(accountId, platformKey, base, date, date + 'T12:00:00.000Z', f, ml, l, src);
}

function seedMax(db) {
  seedAccount(db, 'max', 'Elias Thorne');
  for (const [k, b] of [['facebook', 'facebook'], ['instagram', 'instagram'], ['spotify', 'spotify'], ['apple', 'apple']]) {
    seedPlatform(db, 'max', k, b);
  }
  for (const p of ELIAS_FACEBOOK) seedRow(db, 'max', 'facebook', 'facebook', p.date, { f: p.value, src: p.source });
  for (const p of ELIAS_INSTAGRAM) seedRow(db, 'max', 'instagram', 'instagram', p.date, { f: p.value, src: p.source });
  // Elias spotify: followers 2,064 → 2,122 while monthly listeners 2,196 → 2,558.
  seedRow(db, 'max', 'spotify', 'spotify', '2026-09-06', { f: 2060, ml: 2258, l: 2258 });
  seedRow(db, 'max', 'spotify', 'spotify', '2026-09-12', { f: 2064, ml: 2196, l: 2196 });
  seedRow(db, 'max', 'spotify', 'spotify', '2026-09-20', { f: 2122, ml: 2558, l: 2558 });
  seedRow(db, 'max', 'apple', 'apple', '2026-09-06', {});
  seedRow(db, 'max', 'apple', 'apple', '2026-09-12', {});
  seedRow(db, 'max', 'apple', 'apple', '2026-09-19', {});
}

test('w0-3 · dashboard: every card names its measure; Spotify +362 is monthly listeners, dated', () => {
  const db = freshDb();
  seedMax(db);
  const cards = Object.fromEntries(loadDashboard('max').platformCards.map((c) => [c.platform, c]));

  assert.equal(cards.instagram.measure, 'followers');
  assert.equal(cards.instagram.delta7dAbs, 8851);
  assert.deepEqual([cards.instagram.change7d.from.date, cards.instagram.change7d.to.date], ['2026-09-14', '2026-09-21']);

  assert.equal(cards.spotify.measure, 'monthly_listeners');
  assert.equal(cards.spotify.change7d.noun, 'monthly listeners');
  assert.equal(cards.spotify.delta7dAbs, 362);
  assert.deepEqual([cards.spotify.change7d.from.date, cards.spotify.change7d.to.date], ['2026-09-12', '2026-09-20']);
});

test('w0-3 · dashboard: Facebook og_likes → exact has NO 7-day change, and says why', () => {
  const db = freshDb();
  seedMax(db);
  const fb = loadDashboard('max').platformCards.find((c) => c.platform === 'facebook');
  assert.equal(fb.followers, 15845);
  assert.equal(fb.delta7dAbs, null);
  assert.equal(fb.delta7d, null);
  assert.equal(fb.change7d.reason, 'source-changed');
  assert.equal(fb.change7d.sourceChanged, true);
});

test('w0-3 · dashboard: an all-NULL Apple row is no reading — followers, measure and delta stay null', () => {
  const db = freshDb();
  seedMax(db);
  const d = loadDashboard('max');
  const apple = d.platformCards.find((c) => c.platform === 'apple');
  assert.equal(apple.followers, null);
  assert.equal(apple.measure, null);
  assert.equal(apple.delta7dAbs, null);
  assert.equal(apple.change7d, null);
});

test('w0-3 · dashboard: the Δ7d source rule matches the renderer rule (NULL is untagged, not rounded)', () => {
  const db = freshDb();
  seedAccount(db, 'k', 'K');
  seedPlatform(db, 'k', 'facebook', 'facebook');
  seedRow(db, 'k', 'facebook', 'facebook', '2026-04-01', { f: 13000, src: 'rounded' });
  seedRow(db, 'k', 'facebook', 'facebook', '2026-04-08', { f: 13480, src: null });
  const card = loadDashboard('k').platformCards[0];
  // Old rule: NULL ranked as 'rounded' → +480. New rule: two different sources.
  assert.equal(card.delta7dAbs, null);
  assert.equal(card.change7d.reason, 'source-changed');
});

test('w0-3 · workspace (Roster): no summed reach; each account listed with its measure and date', () => {
  const db = freshDb();
  seedMax(db);
  const a = loadWorkspace({ settings: { user: { name: 'You' }, orgMode: false, aiEnabled: false } }).artists[0];
  assert.equal(a.totalReach, undefined);
  assert.deepEqual(a.audience.map((r) => [r.platformKey, r.measure, r.value, r.date]), [
    ['facebook', 'followers', 15845, '2026-09-21'],
    ['instagram', 'followers', 36802, '2026-09-21'],
    ['spotify', 'monthly_listeners', 2558, '2026-09-20'],
  ]);
  assert.equal(a.hasAudienceData, true);
});

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* ok */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* ok */ }
});
