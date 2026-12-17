'use strict';

// ---------------------------------------------------------------------------
// CALPOST-1 / NAV1-DAY-TZ — calendar grid day key MUST match the post-history
// deep-link window under a non-UTC system timezone.
//
// THE BUG THIS PINS: published_at is stored UTC. The calendar day panel's
// "View in Posts" deep-link scopes the post-history read model by the UTC date
// STRING (substr(published_at,1,10) for [dayIso, dayIso]). If the calendar grid
// instead buckets posts by *local* wall-clock time (new Date(...).getDate()),
// then for any post whose UTC day differs from its local day the grid day key
// disagrees with the deep-link target — clicking a non-empty calendar day lands
// on an EMPTY Posts screen.
//
// This test exercises the TWO read models the screen actually consumes
// (calendar grid bucket -> deep-link window) and asserts the COUNTS match for a
// boundary post. A regression to local-time bucketing flips these assertions.
//
// We pin a deep negative-offset host TZ (US Pacific, UTC-8/-7) so a post stored
// at 02:00Z buckets to the PREVIOUS local day — the exact shape of the 51.7% of
// live posts that shift. Pinned BEFORE requiring any module so Date math is
// deterministic across CI hosts.
// ---------------------------------------------------------------------------

process.env.TZ = 'America/Los_Angeles';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'cal-deeplink-tz-'));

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
const ACC = 'aaaaaaaa-0000-0000-0000-00000000ca11';

function seedAccount(db, id, name) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, name, null, NOW, NOW);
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
    opts.caption || 'Test post', opts.url || null, publishedAt, NOW, null);
}

// The exact dayIso string the calendar VIEW emits for a grid cell, derived the
// same way view.js does: vm.year + (vm.month0 + 1) + selectedDay (the grid day
// key). The grid day key IS the read model's `days` key.
function dayIsoFor(year, month1, dayKey) {
  return [
    year,
    String(month1).padStart(2, '0'),
    String(Number(dayKey)).padStart(2, '0'),
  ].join('-');
}

// For each populated day in the calendar grid, the post-history deep-link for
// that day ([dayIso, dayIso]) must return EXACTLY the panel's post count.
function assertEveryDayDeepLinkMatches(year, month1) {
  const cal = loadCalendar(ACC, year, month1);
  const dayKeys = Object.keys(cal.days);
  assert.ok(dayKeys.length > 0, `expected populated days for ${year}-${month1}`);
  for (const dayKey of dayKeys) {
    const panelCount = cal.days[dayKey].length;
    const dayIso = dayIsoFor(year, month1, dayKey);
    const dl = loadPostHistory(ACC, { startDate: dayIso, asOfDate: dayIso });
    assert.strictEqual(
      dl.total,
      panelCount,
      `day ${dayKey} (${dayIso}): deep-link total ${dl.total} != calendar panel count ${panelCount} ` +
      `— clicking this day would land on a wrong/empty Posts screen`
    );
  }
}

test('CALPOST-1: a boundary post (02:00Z, prev local day) buckets to its UTC day, and the deep-link finds it', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, ACC, 'TZ Boundary Artist');
  // 2024-06-15T02:00:00Z — UTC day 15. Under US Pacific this is 2024-06-14 19:00
  // local. The deep-link filters substr(published_at,1,10)='2024-06-15'.
  seedPost(db, ACC, 'boundary', '2024-06-15T02:00:00.000Z');

  // 2026-09-27 optimize-16 D13: the bucket is the CENTRAL day — 02:00Z Jun 15
  // is 21:00 CDT Jun 14 — and the deep-link filters on the same Central day.
  const cal = loadCalendar(ACC, 2024, 6);
  assert.ok(cal.days[14], 'boundary post buckets on Central day 14');
  assert.strictEqual(cal.days[14].length, 1);
  assert.ok(!cal.days[15], 'boundary post must NOT bucket on UTC day 15');

  const dl = loadPostHistory(ACC, { startDate: '2024-06-14', asOfDate: '2024-06-14' });
  assert.strictEqual(dl.total, 1, 'deep-link for Central day 14 returns the boundary post');
  const dl15 = loadPostHistory(ACC, { startDate: '2024-06-15', asOfDate: '2024-06-15' });
  assert.strictEqual(dl15.total, 0, 'no post lives under the UTC day 15 deep-link');
});

test('CALPOST-1: mid-month — every populated calendar day matches its deep-link count', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, ACC, 'Mid Month Artist');
  // A spread of mid-month posts, several straddling the UTC/local boundary.
  seedPost(db, ACC, 'm1', '2024-06-10T15:00:00.000Z'); // UTC & local day 10
  seedPost(db, ACC, 'm2', '2024-06-15T02:00:00.000Z'); // UTC 15 / local 14
  seedPost(db, ACC, 'm3', '2024-06-15T23:30:00.000Z'); // UTC 15 / local 15
  seedPost(db, ACC, 'm4', '2024-06-16T06:30:00.000Z'); // UTC 16 / local 15 (23:30 PDT)
  seedPost(db, ACC, 'm5', '2024-06-20T12:00:00.000Z'); // UTC & local day 20
  assertEveryDayDeepLinkMatches(2024, 6);
});

test('CALPOST-1: January (month 1) — boundary posts match deep-link, ISO month is "01"', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, ACC, 'January Artist');
  seedPost(db, ACC, 'j1', '2025-01-01T03:00:00.000Z'); // UTC Jan 1 / local Dec 31 2024
  seedPost(db, ACC, 'j2', '2025-01-19T07:00:00.000Z'); // UTC Jan 19 / local Jan 18 23:00 PST
  seedPost(db, ACC, 'j3', '2025-01-19T20:00:00.000Z'); // UTC & local Jan 19
  const cal = loadCalendar(ACC, 2025, 1);
  // 2026-09-27 optimize-16 D13: j1 is Dec 31 21:00 CST — a December post.
  assert.ok(!cal.days[1], 'Central Dec 31 post does not bucket on Jan 1');
  assert.ok(cal.days[19], 'both Jan 19 UTC posts bucket on day 19');
  assert.strictEqual(cal.days[19].length, 2);
  assertEveryDayDeepLinkMatches(2025, 1);
});

test('CALPOST-1: December (month 12) — month-end boundary matches deep-link, no Jan roll', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, ACC, 'December Artist');
  seedPost(db, ACC, 'd1', '2024-12-05T11:00:00.000Z'); // UTC & local Dec 5
  seedPost(db, ACC, 'd2', '2024-12-25T04:00:00.000Z'); // UTC Dec 25 / local Dec 24 20:00 PST
  // UTC Dec 31 23:30 — stays in December under UTC (local is also Dec 31 15:30 PST).
  seedPost(db, ACC, 'd3', '2024-12-31T23:30:00.000Z');
  const cal = loadCalendar(ACC, 2024, 12);
  // 2026-09-27 optimize-16 D13: d2 is Dec 24 22:00 CST.
  assert.ok(cal.days[24] && !cal.days[25], 'Dec 25 04:00Z post buckets on Central day 24');
  assert.ok(cal.days[31], 'UTC Dec 31 post buckets on day 31');
  assertEveryDayDeepLinkMatches(2024, 12);
  // And the December posts do NOT leak into the January 2025 deep-link windows.
  const janRoll = loadPostHistory(ACC, { startDate: '2025-01-01', asOfDate: '2025-01-01' });
  assert.strictEqual(janRoll.total, 0, 'no December post rolls into Jan 1 via deep-link');
});
