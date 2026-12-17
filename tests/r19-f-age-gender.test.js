'use strict';

// 1.9 Plan F, Task 10 (Z2): Spotify age by gender (audience_age_gender),
// shares within one capture only.

const test = require('node:test');
const assert = require('node:assert/strict');
const { world } = require('./helpers/r19-f-world');
const { loadAgeGender } = require('../electron/v2/read-models/age-gender-read-model');

const w = world();
const worlds = [w];
test.after(() => { for (const x of worlds) x.close(); });
w.account('acc-mel', 'Elias Thorne');
const cell = (captured_at, age_band, gender, listeners, extra = {}) => w.ins('audience_age_gender', {
  account_id: 'acc-mel', platform_key: 'spotify', captured_at, period: 'last_28_days', age_band, gender, listeners, ...extra,
});
// 2026-11-09: 18-22 female 300, male 200; 23-27 female 400, non_binary 100.
// An older capture 2026-11-02 with 18-22 female 9000.
cell('2026-11-09', '23-27', 'female', 400);
cell('2026-11-09', '18-22', 'female', 300);
cell('2026-11-09', '23-27', 'non_binary', 100);
cell('2026-11-09', '18-22', 'male', 200);
cell('2026-11-02', '18-22', 'female', 9000);
cell('2026-11-02', '60+', 'male', 50);

const load = () => loadAgeGender(w.db, { accountId: 'acc-mel' });
function emptyWorld() { const e = world(); worlds.push(e); return e; }

test('shares are within one capture', () => {
  const p = load().platforms[0];
  assert.equal(p.capturedAt, '2026-11-09');
  assert.equal(p.total, 1000);
  assert.equal(p.bands[0].cells.female.share, 0.3);
  assert.deepEqual(p.bands.map((b) => b.ageBand), ['18-22', '23-27'], 'no band from the older capture');
  assert.deepEqual(p.bands[0].cells.female, { listeners: 300, share: 0.3 });
  const sum = p.bands.flatMap((b) => Object.values(b.cells)).filter(Boolean).reduce((s, c) => s + c.share, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9, String(sum));
  assert.equal(p.platformKey, 'spotify');
  assert.equal(p.period, 'last_28_days');
  assert.equal(Object.keys(p.sourceFacts).length, 7);
  assert.equal(p.sourceFacts.basis, 'window');
});

test('a cell not stored is null, not zero', () => {
  assert.equal(load().platforms[0].bands[0].cells.non_binary, null);
  assert.equal(load().platforms[0].bands[1].cells.male, null);
  assert.deepEqual(Object.keys(load().platforms[0].bands[0].cells), ['female', 'male', 'non_binary', 'unknown']);
});

test('no rows: available false, no bands', () => {
  assert.deepEqual(loadAgeGender(emptyWorld().db, { accountId: 'acc-mel' }), { available: false, platforms: [] });
});

test('bands sort by their first number, an unknown band last; each window apart', () => {
  const e = emptyWorld();
  e.account('acc-mel');
  const put = (age_band, listeners, period = 'last_28_days') => e.ins('audience_age_gender', {
    account_id: 'acc-mel', platform_key: 'spotify', captured_at: '2026-11-09', period, age_band, gender: 'female', listeners,
  });
  put('60+', 10); put('unknown', 5); put('35-44', 20); put('<18', 3); put('18-22', 30); put('18-22', 7, '');
  const r = loadAgeGender(e.db, { accountId: 'acc-mel' });
  assert.equal(r.platforms.length, 2, 'a capture with no recorded window is its own entry');
  const main = r.platforms.find((p) => p.period === 'last_28_days');
  assert.deepEqual(main.bands.map((b) => b.ageBand), ['<18', '18-22', '35-44', '60+', 'unknown']);
  assert.equal(main.total, 68);
  const bare = r.platforms.find((p) => p.period === '');
  assert.deepEqual([bare.total, bare.bands[0].cells.female.share, bare.sourceFacts.basis], [7, 1, null]);
});
