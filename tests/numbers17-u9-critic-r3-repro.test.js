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

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'u9-cr3-'));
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
const { parseDateToISO } = require('../src/shared/date-parse');

// Critic r3 repro (PLAUSIBLE): FB week-granular labels ("1 week ago" covers
// ages 7-13 d) resolve up to 6 days late. Same caption -> same stable id, but
// the id guard sees a >3-day gap and SALTS it into a second row.
test('critic r3: same post seen as "6 days ago" then "1 week ago" (true age 13d) stays one row', () => {
  freshDb();
  const d1 = parseDateToISO('6 days ago', { referenceDate: new Date('2026-10-07T12:00:00Z') });
  const d2 = parseDateToISO('1 week ago', { referenceDate: new Date('2026-10-14T12:00:00Z') });
  sweep('c', TIS, d1, { _rawDateLabel: '6 days ago' });
  sweep('c', TIS, d2, { _rawDateLabel: '1 week ago' });
  assert.equal(live().length, 1, `split into ${live().length} rows: ${JSON.stringify(live().map(r => [r.external_post_id, r.published_at]))}`);
});

// Critic r3 repro (LOW): the id-keyed ON CONFLICT path (now the COMMON path,
// since the stable id no longer changes) still overwrites published_at with
// each sweep's resolution, unlike the merge path which keeps the earlier date.
test('critic r3: re-sweep with the same stable id keeps the earlier published_at', () => {
  freshDb();
  sweep('c', TIS, '2026-09-30T05:00:00.000Z');
  sweep('c', TIS, '2026-10-01T16:00:31.000Z');
  const rows = live();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].published_at, '2026-09-30T05:00:00.000Z');
});
