'use strict';

// opt-w2-integrate-c-pitching.test.js — optimize-16 W2 integrate, integrator C
// (2026-09-27). Pins the three fixes this round made on the Pitching side:
//   · D5 identity: a SubmitHub curator slug and its title are one curator
//     ("the-wild-is-calling" ≡ "The Wild Is Calling"), apostrophes/emoji/
//     punctuation fold, a disambiguating numeric suffix does NOT, and a name
//     made only of symbols never collapses to "no curator";
//   · "Mark all seen" acknowledges every folded event's twinIds;
//   · the Daily Playlists chart's lowest snapshot carries the kernel callout.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const D = require('../electron/v2/read-models/_pitch-dedupe');
const R = (...p) => pathToFileURL(path.join(__dirname, '..', 'renderer', 'social', ...p)).href;

const row = (o) => ({
  id: 1, account_id: 'a', platform_key: 'submithub', curator_name: 'Lost Panda', playlist_name: null,
  track_title: null, status: 'rejected', date_pitched: null, date_resolved: 'Sep 22, 2025', release_id: null, payload_json: '{}', ...o,
});

test('D5: slug and title are one curator; punctuation, apostrophes and emoji fold', () => {
  assert.equal(D.curatorKey('the-wild-is-calling'), D.curatorKey('The Wild Is Calling'));
  assert.equal(D.curatorKey('lost-panda'), D.curatorKey('Lost Panda'));
  assert.equal(D.curatorKey('jon-g'), D.curatorKey('Jon G.'));
  assert.equal(D.curatorKey('dons_tunes'), D.curatorKey('Don’s Tunes'));
  assert.equal(D.curatorKey('Music Victory 🎶✌\nStandard'), D.curatorKey('Music Victory'));
  assert.equal(D.curatorKey('Steve Marks Music\nStandard'), 'steve marks music');
});

test('D5: a numeric slug suffix is not stripped, and a symbols-only name is not blank', () => {
  assert.notEqual(D.curatorKey('playlistsubs-2'), D.curatorKey('PlaylistSubs'));
  assert.notEqual(D.curatorKey('sugarcoat-1'), D.curatorKey('Sugarcoat'));
  assert.ok(D.curatorKey('🔥🔥'), 'a symbols-only curator keeps its text');
  assert.notEqual(D.pitchIdentityKey(row({ curator_name: '🔥🔥' })), null);
});

test('D5: the slug row and the title row fold to one pitch with both ids', () => {
  const d = D.dedupePitchRows([row({ id: 313, curator_name: 'lost-panda' }), row({ id: 329, curator_name: 'Lost Panda' }),
    row({ id: 9, curator_name: 'Lost Panda', track_title: 'Amber Signal' })]);
  assert.equal(d.uniqueRows, 2, 'a row that names a song stays its own pitch');
  assert.deepEqual(d.rows[0].twinIds, [313, 329]);
});

test('Mark all seen: the acknowledgement covers every twin id, once, as strings', async () => {
  globalThis.__SA_TOAST_SPY__ = () => {};
  const { outcomeAckIds } = await import(R('screens', 'music', 'pitching', 'handlers.js'));
  assert.deepEqual(outcomeAckIds([
    { id: 'e1', twinIds: ['e1', 'e7'] },
    { id: 'e2' },
    { id: 'e3', twinIds: [3, 'e1'] },
    null,
  ]), ['e1', 'e7', 'e2', 'e3', '3']);
});

test('DP chart: the lowest snapshot carries the kernel callout, exactly once', async () => {
  const V = await import(R('screens', 'music', 'pitching', 'followups-view.js'));
  const card = {
    history: [{ at: '2026-06-20', approved: 50 }, { at: '2026-06-27', approved: 46 }, { at: '2026-07-04', approved: 60 }],
    low: { at: '2026-06-27', approved: 46 },
  };
  const s = V.dpChartSeries(card, '2026-09-27T12:00:00Z');
  const withCallout = s.points.filter((p) => p.callout);
  assert.equal(withCallout.length, 1);
  assert.equal(withCallout[0].v, 46);
  assert.equal(withCallout[0].callout, 'Lowest: 46 · Jun 27');
  assert.equal(s.interpolation, 'step');
});
