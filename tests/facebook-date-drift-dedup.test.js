'use strict';

// FBJ-H1 W1: relative-date resolution anchored to scrape context + a
// drift-tolerant FB dedup scan. Covers the class of duplicate documented in
// the investigation: src/shared/date-parse.js resolves "N days ago" against
// `new Date()` unless a referenceDate is threaded through, and the FB
// content-dedup signature (electron/v2/db/helpers/fb-post-dedup.js) embeds
// the resolved calendar day — so a ±1-day drift between two scrapes of the
// SAME post silently produced two rows instead of one.
//
// This file exercises the write path (upsertPost) directly with published_at
// values that are exactly one calendar day apart, simulating what
// date-parse.js would have resolved for the same relative-date label
// ("3 days ago") captured by two scrapes on two different days.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-date-drift-dedup-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertPost } = require('../electron/v2/write-models/posts');
const { parseDateToISO } = require('../src/shared/date-parse');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const LONG_CAPTION = 'New single out everywhere now — link in bio, go stream it today';

test('IDEMPOTENCY PROOF: same post scraped on two consecutive days (relative-date drift) dedups to ONE row — forward order', () => {
  freshDb();
  upsertAccount({ id: 'acc-drift1', name: 'Drift Forward' });

  // Simulate: post said "3 days ago" on scrape day 1 (2026-06-10) → resolves
  // to 2026-06-07. The SAME post, still saying "3 days ago" because it wasn't
  // re-scraped for a few days, is scraped again on 2026-06-11 → resolves to
  // 2026-06-08 (drifted by 1 day) because the referenceDate advanced.
  const scrapeDay1 = new Date('2026-06-10T12:00:00.000Z');
  const scrapeDay2 = new Date('2026-06-11T09:00:00.000Z');

  const dateLabel = '3 days ago';
  const resolved1 = parseDateToISO(dateLabel, { referenceDate: scrapeDay1 });
  const resolved2 = parseDateToISO(dateLabel, { referenceDate: scrapeDay2 });
  // Sanity: the two reference dates really do produce drifted calendar days.
  assert.notEqual(resolved1.slice(0, 10), resolved2.slice(0, 10), 'test setup must actually exercise day drift');

  // Scrape 1: real pfbid extracted, contextScrapedAt = scrapeDay1.
  const r1 = upsertPost({
    accountId: 'acc-drift1', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'pfbidDrift111', caption: LONG_CAPTION, date: dateLabel, likes: 10,
      url: 'https://facebook.com/x/posts/pfbidDrift111' },
    indexedAt: scrapeDay1.toISOString(),
    contextScrapedAt: scrapeDay1,
  });

  // Scrape 2: permalink missed this time → fb_ fallback id, contextScrapedAt
  // = scrapeDay2 (drifted resolution of the same "3 days ago" label).
  const r2 = upsertPost({
    accountId: 'acc-drift1', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'fb_driftfallback1', caption: LONG_CAPTION, date: dateLabel, likes: 12 },
    indexedAt: scrapeDay2.toISOString(),
    contextScrapedAt: scrapeDay2,
  });

  assert.equal(r1.id, r2.id, 'drifted re-scrape must map to the SAME post row');
  assert.equal(r2.merged, true, 'second scrape should merge, not insert a duplicate');

  const rows = getDb().prepare('SELECT * FROM posts WHERE account_id = ?').all('acc-drift1');
  assert.equal(rows.length, 1, 'exactly one row despite the 1-day drift');
});

test('IDEMPOTENCY PROOF: same post scraped on two consecutive days (relative-date drift) dedups to ONE row — reverse order', () => {
  freshDb();
  upsertAccount({ id: 'acc-drift2', name: 'Drift Reverse' });

  const scrapeDay1 = new Date('2026-06-10T12:00:00.000Z');
  const scrapeDay2 = new Date('2026-06-11T09:00:00.000Z');
  const dateLabel = '3 days ago';

  // Reverse ordering: fb_ fallback arrives FIRST (day2, later drifted date),
  // then the real pfbid arrives on a re-scrape resolving to day1's date.
  const r1 = upsertPost({
    accountId: 'acc-drift2', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'fb_driftfallback2', caption: LONG_CAPTION, date: dateLabel, likes: 12 },
    indexedAt: scrapeDay2.toISOString(),
    contextScrapedAt: scrapeDay2,
  });
  const r2 = upsertPost({
    accountId: 'acc-drift2', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'pfbidDrift222', caption: LONG_CAPTION, date: dateLabel, likes: 10,
      url: 'https://facebook.com/x/posts/pfbidDrift222' },
    indexedAt: scrapeDay1.toISOString(),
    contextScrapedAt: scrapeDay1,
  });

  assert.equal(r1.id, r2.id, 'drifted re-scrape must map to the SAME post row regardless of arrival order');
  assert.equal(r2.merged, true, 'second scrape should merge, not insert a duplicate');

  const rows = getDb().prepare('SELECT * FROM posts WHERE account_id = ?').all('acc-drift2');
  assert.equal(rows.length, 1, 'exactly one row despite the 1-day drift, order-independent');
});

test('drift tolerance also closes the FAST PATH (canonical_key already migrated to a signature) across a 1-day gap', () => {
  freshDb();
  upsertAccount({ id: 'acc-drift3', name: 'Fast Path Drift' });

  // First scrape resolves the post to 2026-06-07 and its canonical_key becomes
  // the signature computed FOR THAT DAY.
  const r1 = upsertPost({
    accountId: 'acc-drift3', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'fb_fastpathA', caption: LONG_CAPTION, date: '2026-06-07T10:00:00.000Z', likes: 1 },
    indexedAt: '2026-06-07T10:00:00.000Z',
  });

  // Re-scrape resolves the SAME post to 2026-06-08 (drifted by 1 day) and
  // supplies the real pfbid this time. Without fast-path drift tolerance this
  // would compute a DIFFERENT canonical_key and insert a duplicate row.
  const r2 = upsertPost({
    accountId: 'acc-drift3', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'pfbidFastpathB', caption: LONG_CAPTION, date: '2026-06-08T10:00:00.000Z', likes: 2,
      url: 'https://facebook.com/x/posts/pfbidFastpathB' },
    indexedAt: '2026-06-08T10:00:00.000Z',
  });

  assert.equal(r1.id, r2.id, 'fast-path lookup must tolerate a 1-day drift');
  assert.equal(r2.merged, true);
  const rows = getDb().prepare('SELECT * FROM posts WHERE account_id = ?').all('acc-drift3');
  assert.equal(rows.length, 1);
});

test('REAL⇄REAL GUARD survives drift tolerance: two distinct real posts on ADJACENT days, identical caption → still 2 rows', () => {
  freshDb();
  upsertAccount({ id: 'acc-drift4', name: 'Adjacent Real' });

  // A daily templated caption posted on two consecutive real days, both with
  // real pfbid ids. Widening the dedup search window to ±1 day must NOT merge
  // these — the _isSafeFbMerge guard (real⇄real never merges) still applies.
  const r1 = upsertPost({
    accountId: 'acc-drift4', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'pfbidAdjacentA', caption: LONG_CAPTION, date: '2026-06-07T08:00:00.000Z', likes: 5,
      url: 'https://facebook.com/x/posts/pfbidAdjacentA' },
    indexedAt: '2026-06-07T08:00:00.000Z',
  });
  const r2 = upsertPost({
    accountId: 'acc-drift4', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'pfbidAdjacentB', caption: LONG_CAPTION, date: '2026-06-08T08:00:00.000Z', likes: 9,
      url: 'https://facebook.com/x/posts/pfbidAdjacentB' },
    indexedAt: '2026-06-08T08:00:00.000Z',
  });

  assert.notEqual(r1.id, r2.id, 'two real pfbids on adjacent days must NOT collapse into one row');
  assert.ok(!r2.merged, 'second real post inserts, does not merge');
  const rows = getDb().prepare('SELECT * FROM posts WHERE account_id = ?').all('acc-drift4');
  assert.equal(rows.length, 2, 'both real posts preserved across adjacent days — no silent data loss');
});

test('drift tolerance does not reach 4 days out: posts 4 days apart stay distinct (U9 widened the window to ±3 days)', () => {
  freshDb();
  upsertAccount({ id: 'acc-drift5', name: 'Two Days Apart' });

  const r1 = upsertPost({
    accountId: 'acc-drift5', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'fb_twoDaysA', caption: LONG_CAPTION, date: '2026-06-07T08:00:00.000Z', likes: 1 },
    indexedAt: '2026-06-07T08:00:00.000Z',
  });
  const r2 = upsertPost({
    accountId: 'acc-drift5', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'fb_twoDaysB', caption: LONG_CAPTION, date: '2026-06-11T08:00:00.000Z', likes: 2 },
    indexedAt: '2026-06-11T08:00:00.000Z',
  });

  assert.notEqual(r1.id, r2.id, 'a 4-day gap is outside the ±3 day drift tolerance window — distinct rows');
  const rows = getDb().prepare('SELECT * FROM posts WHERE account_id = ?').all('acc-drift5');
  assert.equal(rows.length, 2);
});

test('existing signature-keyed rows are not invalidated: exact same-day re-scrape (no drift) still merges via the fast path', () => {
  freshDb();
  upsertAccount({ id: 'acc-drift6', name: 'No Migration Needed' });

  // A row written before this fix (or by a non-drifted scrape) keeps its
  // canonical_key = signature computed for its exact day. A same-day re-scrape
  // must still hit the fast path directly (sig === sig), proving no migration
  // of stored signatures was needed for this fix to work.
  const r1 = upsertPost({
    accountId: 'acc-drift6', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'fb_noMigrationA', caption: LONG_CAPTION, date: '2026-06-07T08:00:00.000Z', likes: 1 },
    indexedAt: '2026-06-07T08:00:00.000Z',
  });
  const r2 = upsertPost({
    accountId: 'acc-drift6', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'pfbidNoMigrationB', caption: LONG_CAPTION, date: '2026-06-07T20:00:00.000Z', likes: 2,
      url: 'https://facebook.com/x/posts/pfbidNoMigrationB' },
    indexedAt: '2026-06-07T20:00:00.000Z',
  });

  assert.equal(r1.id, r2.id);
  assert.equal(r2.merged, true);
  const rows = getDb().prepare('SELECT * FROM posts WHERE account_id = ?').all('acc-drift6');
  assert.equal(rows.length, 1);
});

// ── date-parse.js referenceDate coverage (root of the drift) ─────────────────

test('date-parse: relative label resolves to different days when referenceDate advances by 1 day', () => {
  const day1 = new Date('2026-06-10T12:00:00.000Z');
  const day2 = new Date('2026-06-11T09:00:00.000Z');
  const a = parseDateToISO('3 days ago', { referenceDate: day1 });
  const b = parseDateToISO('3 days ago', { referenceDate: day2 });
  assert.notEqual(a.slice(0, 10), b.slice(0, 10), 'this is the root cause the write-path fix compensates for');
});

test('date-parse: same referenceDate always resolves the same relative label identically (stable within one scrape)', () => {
  const ref = new Date('2026-06-10T12:00:00.000Z');
  const a = parseDateToISO('3 days ago', { referenceDate: ref });
  const b = parseDateToISO('3 days ago', { referenceDate: ref });
  assert.equal(a, b, 'anchoring to a single scrape-context referenceDate makes resolution deterministic');
});
