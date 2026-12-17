'use strict';

// 2026-09-27 optimize-16 D13 — Central (America/Chicago) is the one day basis
// for posts, readings and "today" in the main-process read models (display
// default only: workspaceTimezone is never read or written).
//
// Host TZ is pinned to Asia/Tokyo (far from both UTC and Central) BEFORE any
// module loads, so neither a UTC slice nor a host-local getDate() can pass.
process.env.TZ = 'Asia/Tokyo';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

const {
  centralDayKey, centralTodayKey, mondayOfDay, centralDaySql, CENTRAL_TZ,
} = require('../electron/v2/read-models/_date-utils');
const { CLONE_FIXTURE, CLONE_FIXTURE_SKIP } = require('./_clone-fixture.cjs');

test('basis constant is America/Chicago', () => {
  assert.equal(CENTRAL_TZ, 'America/Chicago');
});

test('DST spring-forward 2026-03-08 (02:00 CST -> 03:00 CDT)', () => {
  assert.equal(centralDayKey('2026-03-08T05:59:59.000Z'), '2026-03-07'); // 23:59:59 CST
  assert.equal(centralDayKey('2026-03-08T06:00:00.000Z'), '2026-03-08'); // 00:00 CST
  assert.equal(centralDayKey('2026-03-08T07:59:00.000Z'), '2026-03-08'); // 01:59 CST
  assert.equal(centralDayKey('2026-03-08T08:00:00.000Z'), '2026-03-08'); // 03:00 CDT
  // First CDT midnight is 05:00Z on Mar 9.
  assert.equal(centralDayKey('2026-03-09T04:59:59.000Z'), '2026-03-08');
  assert.equal(centralDayKey('2026-03-09T05:00:00.000Z'), '2026-03-09');
});

test('DST fall-back 2026-11-01 (02:00 CDT -> 01:00 CST), including the repeated hour', () => {
  assert.equal(centralDayKey('2026-11-01T04:59:59.000Z'), '2026-10-31'); // 23:59:59 CDT
  assert.equal(centralDayKey('2026-11-01T05:00:00.000Z'), '2026-11-01'); // 00:00 CDT
  assert.equal(centralDayKey('2026-11-01T06:30:00.000Z'), '2026-11-01'); // 01:30 CDT
  assert.equal(centralDayKey('2026-11-01T07:30:00.000Z'), '2026-11-01'); // 01:30 CST (repeat)
  // First CST midnight is 06:00Z on Nov 2.
  assert.equal(centralDayKey('2026-11-02T05:59:59.000Z'), '2026-11-01');
  assert.equal(centralDayKey('2026-11-02T06:00:00.000Z'), '2026-11-02');
});

test('23:30 UTC posts are the same Central day; 00:30-04:59 UTC (CDT) are the day before', () => {
  assert.equal(centralDayKey('2026-09-14T23:30:00.000Z'), '2026-09-14'); // 18:30 CDT
  assert.equal(centralDayKey('2026-01-14T23:30:00.000Z'), '2026-01-14'); // 17:30 CST
  assert.equal(centralDayKey('2026-09-15T00:30:00.000Z'), '2026-09-14'); // 19:30 CDT
  assert.equal(centralDayKey('2026-09-15T04:59:00.000Z'), '2026-09-14'); // 23:59 CDT
  assert.equal(centralDayKey('2026-01-15T05:59:00.000Z'), '2026-01-14'); // 23:59 CST
});

test('midnight-Central edge (also the Central-midnight day-only encoding)', () => {
  assert.equal(centralDayKey('2026-04-22T05:00:00.000Z'), '2026-04-22'); // 00:00 CDT
  assert.equal(centralDayKey('2025-11-22T06:00:00.000Z'), '2025-11-22'); // 00:00 CST
  assert.equal(centralDayKey('2026-04-22T04:59:59.999Z'), '2026-04-21');
});

test('bare dates and UTC-midnight stamps keep their written day', () => {
  assert.equal(centralDayKey('2026-05-01'), '2026-05-01');
  assert.equal(centralDayKey('2026-05-01T00:00:00.000Z'), '2026-05-01');
  assert.equal(centralDayKey('2026-05-01T00:00:00Z'), '2026-05-01');
  assert.equal(centralDayKey('2026-05-01T00:00Z'), '2026-05-01');
  assert.equal(centralDayKey('2026-05-01T00:00:00+00:00'), '2026-05-01');
});

test('offsets, zone-less SQLite datetimes (read as UTC), Date and ms inputs', () => {
  assert.equal(centralDayKey('2026-09-14T21:36:00-05:00'), '2026-09-14');
  assert.equal(centralDayKey('2026-09-15 02:36:00'), '2026-09-14'); // UTC, never host-local Tokyo
  assert.equal(centralDayKey(new Date('2026-09-15T02:36:00Z')), '2026-09-14');
  assert.equal(centralDayKey(Date.parse('2026-09-15T02:36:00Z')), '2026-09-14');
  assert.equal(centralDayKey(null), null);
  assert.equal(centralDayKey(''), null);
  assert.equal(centralDayKey('garbage'), null);
});

test('centralTodayKey and mondayOfDay', () => {
  assert.equal(centralTodayKey('2026-09-28T03:00:00.000Z'), '2026-09-27');
  assert.equal(centralTodayKey(Date.parse('2026-09-28T03:00:00.000Z')), '2026-09-27');
  assert.match(centralTodayKey(), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(mondayOfDay('2026-09-13'), '2026-09-07'); // Sunday -> previous Monday
  assert.equal(mondayOfDay('2026-09-14'), '2026-09-14');
  assert.equal(mondayOfDay('2026-03-08'), '2026-03-02');
  assert.equal(mondayOfDay('2026-11-01'), '2026-10-26');
});

test('SQL sa_central_day() agrees with centralDayKey()', () => {
  const db = new DatabaseSync(':memory:');
  const expr = centralDaySql(db, 'v');
  assert.equal(expr, 'sa_central_day(v)');
  assert.equal(centralDaySql(db, 'x'), 'sa_central_day(x)'); // idempotent
  const cases = [
    '2026-03-08T04:30:00.000Z', '2026-03-08T08:30:00.000Z', '2026-11-01T06:30:00.000Z',
    '2026-11-01T07:30:00.000Z', '2026-09-15T00:30:00.000Z', '2026-05-01', '2026-05-01T00:00:00.000Z',
  ];
  for (const v of cases) {
    assert.equal(db.prepare('SELECT sa_central_day(?) AS d').get(v).d, centralDayKey(v), v);
  }
  assert.equal(db.prepare('SELECT sa_central_day(NULL) AS d').get().d, null);
  db.close();
});

test('a db double without .function() falls back to the UTC substr', () => {
  assert.equal(centralDaySql({ prepare() {} }, 'p.published_at'), 'substr(p.published_at, 1, 10)');
});

// Reproduces the owner-approved before/after counts (MORNING-DECISIONS §4)
// on the frozen clone fixture, opened READ-ONLY.
test('clone fixture: 196 Elias / 32 Delia posts move one day earlier; 12 / 3 change Monday-start week', { skip: CLONE_FIXTURE_SKIP }, () => {
  const db = new DatabaseSync(CLONE_FIXTURE, { readOnly: true });
  try {
    const rows = db.prepare(`
      SELECT a.name AS name, p.platform_key AS pk, p.published_at AS t,
             substr(coalesce(p.title, p.caption, ''), 1, 60) AS cap
        FROM posts p JOIN accounts a ON a.id = p.account_id
       WHERE p.deleted_at IS NULL AND p.published_at IS NOT NULL`).all();
    const out = {};
    const examples = {};
    for (const r of rows) {
      const o = out[r.name] || (out[r.name] = { shift: 0, earlier: 0, week: 0, byPk: {} });
      const utc = String(r.t).slice(0, 10);
      const ct = centralDayKey(r.t);
      if (ct === utc) continue;
      o.shift += 1;
      if (ct < utc) o.earlier += 1;
      o.byPk[r.pk] = (o.byPk[r.pk] || 0) + 1;
      if (mondayOfDay(ct) !== mondayOfDay(utc)) o.week += 1;
      if (/just the two of us/i.test(r.cap) && r.pk === 'instagram') examples.two = { utc, ct };
      if (/bubl/i.test(r.cap) && /^youtube/.test(r.pk)) examples.dubre = { utc, ct };
    }
    const max = out['Elias Thorne'];
    const kit = out['Delia Marsh'];
    assert.equal(max.shift, 196);
    assert.equal(max.earlier, 196);
    assert.equal(max.week, 12);
    assert.deepEqual(max.byPk, { instagram: 35, instagram_2: 61, tiktok: 17, tiktok_2: 34, twitch: 5, youtube: 22, youtube_2: 22 });
    assert.equal(kit.shift, 32);
    assert.equal(kit.earlier, 32);
    assert.equal(kit.week, 3);
    assert.deepEqual(kit.byPk, { facebook: 10, instagram: 22 });
    if (examples.two) assert.deepEqual(examples.two, { utc: '2026-09-14', ct: '2026-09-13' });
    if (examples.dubre) assert.deepEqual(examples.dubre, { utc: '2026-09-16', ct: '2026-09-15' });

    // SQL path agrees on the whole table (228 = 196 + 32).
    const expr = centralDaySql(db, 'published_at');
    const n = db.prepare(`SELECT count(*) AS c FROM posts
      WHERE deleted_at IS NULL AND published_at IS NOT NULL AND ${expr} <> substr(published_at, 1, 10)`).get().c;
    assert.equal(n, 228);
  } finally {
    db.close();
  }
});
