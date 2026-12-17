'use strict';

// ---------------------------------------------------------------------------
// CALENDAR-TZ (east-of-UTC) — locks the round-3 UTC buffered-range fix.
//
// The calendar grid buckets posts by the UTC date string and the "View in
// Posts" deep-link filters the same way. The calendar query also applies a
// buffered date range. The ORIGINAL bounds used LOCAL-time Date instants
// (new Date(year, month, 1)); under a POSITIVE-offset (east-of-UTC) timezone
// the local-midnight upper bound falls BEFORE UTC month-end, so a late-UTC
// month-end post was DROPPED from the grid query while the deep-link still
// returned it — re-opening the panel≠deep-link mismatch CALPOST-1 closed.
//
// The fix computes the bounds with Date.UTC so the query window is
// timezone-independent. The existing calendar TZ tests pin WEST-of-UTC zones
// (LA / NY), under which the old local bounds shift LATER in UTC and keep the
// month-end post — so they pass with both the buggy AND fixed bounds and never
// exercise this case. This file pins Asia/Tokyo (UTC+9) and seeds a late-UTC
// month-end post: it passes with the UTC bounds and FAILS if reverted to local.
//
// TZ pinned BEFORE requiring any module so Date math is deterministic.
// ---------------------------------------------------------------------------

process.env.TZ = 'Asia/Tokyo';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'cal-deeplink-tz-east-'));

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
    exports: { info() {}, warn() {}, error() {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadCalendar } = require('../electron/v2/read-models/calendar-read-model');
const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');

let _n = 0;
function freshDb() {
  closeDatabase();
  bootstrap(path.join(TEST_BASE, 'db-' + (++_n) + '.sqlite'));
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

const NOW = new Date().toISOString();
const ACC = 'aaaaaaaa-0000-0000-0000-0000000ca11e';

function seedAccount(db, id, name) {
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, name, null, NOW, NOW);
}
function seedPost(db, accountId, externalId, publishedAt, opts = {}) {
  const platformKey = opts.platformKey || 'instagram';
  const basePlatform = opts.basePlatform || 'instagram';
  const canonicalKey = `${platformKey}\x00${externalId}`;
  db.prepare(`
    INSERT OR IGNORE INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       caption, url, published_at, indexed_at, deleted_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')
  `).run(accountId, platformKey, basePlatform, externalId, canonicalKey,
    opts.caption || 'Test post', null, publishedAt, NOW, null);
}
function dayIsoFor(year, month1, dayKey) {
  return [year, String(month1).padStart(2, '0'), String(Number(dayKey)).padStart(2, '0')].join('-');
}
function assertEveryDayDeepLinkMatches(year, month1) {
  const cal = loadCalendar(ACC, year, month1);
  const dayKeys = Object.keys(cal.days);
  assert.ok(dayKeys.length > 0, `expected populated days for ${year}-${month1}`);
  for (const dayKey of dayKeys) {
    const panelCount = cal.days[dayKey].length;
    const dayIso = dayIsoFor(year, month1, dayKey);
    const dl = loadPostHistory(ACC, { startDate: dayIso, asOfDate: dayIso });
    assert.strictEqual(dl.total, panelCount,
      `day ${dayKey} (${dayIso}): deep-link total ${dl.total} != panel count ${panelCount}`);
  }
}

test('CALENDAR-TZ east: a late-UTC month-END post is kept by the grid query and matches its deep-link (Asia/Tokyo)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, ACC, 'Tokyo Month-End Artist');
  // 2026-06-30T20:00:00Z — UTC June 30 (local July 1 05:00 in Tokyo). The OLD
  // local-time bufEnd for June = 2026-07-01T00:00 local = 2026-06-30T15:00:00Z,
  // which would EXCLUDE this post (published_at > bufEnd) from the grid query
  // while the deep-link [2026-06-30,2026-06-30] still returns it. The UTC bounds
  // (bufEnd = 2026-07-01T00:00:00Z) keep it.
  seedPost(db, ACC, 'eom', '2026-06-30T20:00:00.000Z');
  // A plain mid-month post for company.
  seedPost(db, ACC, 'mid', '2026-06-12T10:00:00.000Z');

  const cal = loadCalendar(ACC, 2026, 6);
  assert.ok(cal.days[30], 'late-UTC month-end post appears on grid day 30 (not dropped)');
  assert.strictEqual(cal.days[30].length, 1, 'exactly the one month-end post on day 30');
  // Parity: every populated day's panel count == its single-day deep-link total.
  assertEveryDayDeepLinkMatches(2026, 6);
});

test('CALENDAR-TZ east: month-START boundary also matches (Asia/Tokyo)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, ACC, 'Tokyo Month-Start Artist');
  // 2026-06-01T00:30:00Z — UTC June 1 (local June 1 09:30 Tokyo). Must land on
  // day 1 and match its deep-link.
  // 2026-09-27 optimize-16 D13: 00:30Z Jun 1 is May 31 19:30 CDT (Central
  // day basis); 06:30Z Jun 1 is 01:30 CDT Jun 1 and lands on day 1.
  seedPost(db, ACC, 'som', '2026-06-01T06:30:00.000Z');
  seedPost(db, ACC, 'may-eve', '2026-06-01T00:30:00.000Z');
  seedPost(db, ACC, 'mid2', '2026-06-18T13:00:00.000Z');
  const cal = loadCalendar(ACC, 2026, 6);
  assert.ok(cal.days[1] && cal.days[1].length === 1, 'Central June 1 post buckets on day 1');
  assert.strictEqual(loadCalendar(ACC, 2026, 5).days[31][0].externalPostId, 'may-eve');
  assertEveryDayDeepLinkMatches(2026, 6);
});
