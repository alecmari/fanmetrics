'use strict';
// D5: a feed with no/unparsable releaseDate must not strand a Mac in the ring forever.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ringDecision, ringClockStart, MAX_RING_WAIT_HOURS } = require('../electron/updater-logic');

const ring = { early_device_ids: ['early'] };
const H = 3600000;

test('missing releaseDate: clock starts at download time and max_wait eventually installs', () => {
  const downloaded = Date.UTC(2026, 10, 1);
  for (const bad of [null, undefined, '', 'not a date']) {
    const releasedAt = ringClockStart(bad, downloaded);
    const early = ringDecision({ ring, releasedAt, deviceId: 'me', now: downloaded + 1 * H });
    assert.equal(early.install, false);
    assert.ok(early.waitUntil, 'wait is bounded');
    const late = ringDecision({ ring, releasedAt, deviceId: 'me', now: downloaded + (MAX_RING_WAIT_HOURS + 1) * H });
    assert.equal(late.install, true);
    assert.equal(late.reason, 'max_wait');
  }
});

test('valid releaseDate is kept as is', () => {
  assert.equal(ringClockStart('2026-10-01T00:00:00Z', Date.now()), '2026-10-01T00:00:00Z');
});

test('main.js feeds the ring clock through ringClockStart', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  assert.match(src, /releasedAt: updaterLogic\.ringClockStart\(info\.releaseDate/);
});
