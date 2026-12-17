'use strict';
// U9 round-2 critic repro: guard boundary (timestamps) vs signature window (day strings).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'u9-critic-r2-'));
require.cache[require.resolve('electron')] = { id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true, exports: { app: { getPath: () => TEST_BASE } } };
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertPost } = require('../electron/v2/write-models/posts');
const { _stableFbFallbackIdFor } = require('../src/scrapers/facebook');
process.on('exit', () => { try { closeDatabase(); } catch (_) {} try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {} });
const VENMO = 'Watch for free or support via Venmo @delia-marsh-12 — every bit helps us keep the livestream going';
function sweep(acc, isoDate) {
  const id = _stableFbFallbackIdFor({ caption: VENMO }, isoDate, new Set());
  return upsertPost({ accountId: acc, platformKey: 'facebook', basePlatform: 'facebook', post: { id, caption: VENMO, date: isoDate }, indexedAt: isoDate, contextScrapedAt: isoDate });
}
test('guard says "different post" (gap 3.2d) but signature window (±3 calendar days) merges into the older row anyway', () => {
  bootstrap(path.join(TEST_BASE, 'a.sqlite'));
  upsertAccount({ id: 'c', name: 'C' });
  const r1 = sweep('c', '2026-09-30T05:00:00.000Z');
  const r2 = sweep('c', '2026-10-03T10:00:00.000Z');
  const rows = getDb().prepare('SELECT id, external_post_id, published_at FROM posts WHERE account_id=? AND deleted_at IS NULL').all('c');
  // Consistent behaviour would be EITHER one row with the original date kept, OR two rows.
  const older = rows.find(r => r.id === r1.id);
  assert.ok(rows.length === 2 || (older && older.published_at === '2026-09-30T05:00:00.000Z'),
    `r1=${r1.id} r2=${r2.id} merged=${!!r2.merged} rows=${JSON.stringify(rows)}`);
});
