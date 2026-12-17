'use strict';

// tests/opt-w2-u2d5-pitch-dedupe.test.js — optimize-16 w2pre, unit u2d5
// (2026-09-25). Decision D5 read side: the pure twin-folding function every
// pitch loader uses. No DB.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  dedupePitchRows, dedupePitchEvents, uniquePitchRows, pitchIdentityKey, curatorKey,
} = require('../electron/v2/read-models/_pitch-dedupe');

const row = (o) => ({
  id: 1, account_id: 'A', platform_key: 'dailyplaylists', curator_name: 'Steve Marks Music',
  playlist_name: 'Indie Pop', track_title: 'Middle of Nowhere', status: 'pending',
  date_pitched: '2026-06-17', date_resolved: null, ...o,
});

test('curatorKey drops the tier line, trims and case-folds', () => {
  assert.equal(curatorKey('Steve Marks Music\nStandard'), 'steve marks music');
  assert.equal(curatorKey('  Steve Marks Music  '), 'steve marks music');
  assert.equal(curatorKey('Beau Audio\r\nPremium'), 'beau audio');
  assert.equal(curatorKey(null), '');
});

test('identity: tier line, case and spacing do not split a pitch; artist, platform, playlist, track and day do', () => {
  const k = pitchIdentityKey(row({ curator_name: 'Steve Marks Music\nStandard' }));
  assert.equal(pitchIdentityKey(row({ curator_name: 'STEVE marks music', playlist_name: ' indie pop ' })), k);
  assert.equal(pitchIdentityKey(row({ date_pitched: '2026-06-17T14:00:00Z' })), k, 'same calendar day');
  for (const diff of [{ account_id: 'B' }, { platform_key: 'submithub' }, { playlist_name: 'Other' },
    { track_title: 'September' }, { date_pitched: '2026-07-01' }]) {
    assert.notEqual(pitchIdentityKey(row(diff)), k, JSON.stringify(diff));
  }
  assert.equal(pitchIdentityKey(row({ date_pitched: null })), pitchIdentityKey(row({ date_pitched: '' })), 'NULL and blank are one blank');
  assert.equal(pitchIdentityKey(row({ date_pitched: 'Oct 03, 2025' })), pitchIdentityKey(row({ date_pitched: '2025-10-03' })));
});

test('a row with neither curator nor playlist has no identity and is never folded (absent is not "the same")', () => {
  assert.equal(pitchIdentityKey(row({ curator_name: '', playlist_name: null })), null);
  const r = dedupePitchRows([
    row({ id: 1, curator_name: '', playlist_name: '', status: 'accepted' }),
    row({ id: 2, curator_name: null, playlist_name: null, status: 'rejected' }),
    row({ id: 3, curator_name: '', playlist_name: '', status: 'rejected' }),
  ]);
  assert.equal(r.uniqueRows, 3);
  assert.equal(r.twinsFolded, 0);
});

test('status priority accepted > rejected > pending; the latest-inserted winner is the base; twinIds carry every id', () => {
  const r = dedupePitchRows([
    row({ id: 10, status: 'pending', playlist_saves: 861 }),
    row({ id: 250, curator_name: 'Steve Marks Music\nStandard', status: 'accepted', date_resolved: '2026-06-25', playlist_saves: 864 }),
    row({ id: 30, status: 'rejected', date_resolved: '2026-06-20' }),
  ]);
  assert.deepEqual({ raw: r.rawRows, unique: r.uniqueRows, folded: r.twinsFolded }, { raw: 3, unique: 1, folded: 2 });
  const m = r.rows[0];
  assert.equal(m.status, 'accepted');
  assert.equal(m.id, 250);
  assert.equal(m.playlist_saves, 864, 'later-inserted value wins');
  assert.equal(m.date_resolved, '2026-06-25', 'resolved date comes from the winning status only');
  assert.deepEqual(m.twinIds, [10, 30, 250]);
  assert.equal(m.twinCount, 3);
});

test('earliest date_pitched across twins, earliest date_resolved among the winning status; text never beats a real date', () => {
  const r = dedupePitchRows([
    row({ id: 1, date_pitched: '', status: 'accepted', date_resolved: 'Jun 30, 2026' }),
    row({ id: 2, date_pitched: null, status: 'accepted', date_resolved: '2026-06-21' }),
    row({ id: 3, date_pitched: '', status: 'accepted', date_resolved: '4 months ago' }),
  ]);
  assert.equal(r.uniqueRows, 1);
  assert.equal(r.rows[0].date_resolved, '2026-06-21');
  assert.equal(r.rows[0].date_pitched, null, 'no twin has a pitch date: stays absent');
});

test('input order is kept, inputs are never mutated, single rows still carry twinIds', () => {
  const a = row({ id: 1, track_title: 'A' });
  const b = row({ id: 2, track_title: 'B' });
  const a2 = row({ id: 3, track_title: 'A', curator_name: 'Steve Marks Music\nStandard', status: 'rejected' });
  const frozen = [a, b, a2].map((x) => Object.freeze({ ...x }));
  const out = uniquePitchRows(frozen);
  assert.deepEqual(out.map((x) => x.track_title), ['A', 'B']);
  assert.deepEqual(out[1].twinIds, [2]);
  assert.equal(frozen[0].twinIds, undefined);
});

test('empty and non-array input is an honest empty result', () => {
  assert.deepEqual(dedupePitchRows(null), { rows: [], rawRows: 0, uniqueRows: 0, twinsFolded: 0 });
  assert.deepEqual(dedupePitchRows([]).rows, []);
});

test('events: one per decision; earliest sighting kept; seen/acknowledged when any twin was', () => {
  const ev = (o) => ({ id: 'e1', account_id: 'A', platform_key: 'dailyplaylists', curator_name: 'X\nStandard',
    playlist_name: 'P', track_title: 'T', old_status: null, new_status: 'rejected', occurred_at: '2026-07-13T15:00:00Z',
    seen: 0, acknowledged_at: null, ...o });
  const r = dedupePitchEvents([
    ev({ id: 'e2' }),
    ev({ id: 'e1', curator_name: 'X', old_status: 'pending', occurred_at: '2026-07-06T16:00:00Z', seen: 1, acknowledged_at: '2026-07-07T00:00:00Z' }),
    ev({ id: 'e3', new_status: 'accepted' }),
  ]);
  assert.equal(r.rawEvents, 3);
  assert.equal(r.uniqueEvents, 2);
  const rej = r.events.find((e) => e.new_status === 'rejected');
  assert.equal(rej.id, 'e1');
  assert.equal(rej.old_status, 'pending');
  assert.equal(rej.seen, 1);
  assert.equal(rej.acknowledged_at, '2026-07-07T00:00:00Z');
  assert.deepEqual(rej.twinIds.slice().sort(), ['e1', 'e2']);
});
