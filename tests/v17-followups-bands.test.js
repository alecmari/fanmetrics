'use strict';

// 1.7 U11a rev 1 (critic F7): the shared follow-up rule's band boundaries
// must equal the weekly brief's PENDING_BANDS. The brief does not export them,
// so this reads its source: change one, change the other.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { BAND_MIN_DAYS, bandIsDue, FOLLOW_UP_AFTER_DAYS } = require('../electron/shared/followups');

test('BAND_MIN_DAYS equals weekly-brief PENDING_BANDS[].min', () => {
  const src = fs.readFileSync(path.join(__dirname, '../electron/v2/read-models/weekly-brief-read-model.js'), 'utf8');
  const m = /const PENDING_BANDS = Object\.freeze\(\[([\s\S]*?)\]\);/.exec(src);
  assert.ok(m, 'PENDING_BANDS found in the brief');
  const bands = [...m[1].matchAll(/key:\s*'([^']+)'[^}]*?min:\s*(\d+)/g)].map((x) => [x[1], Number(x[2])]);
  assert.ok(bands.length >= 4);
  for (const [key, min] of bands) {
    assert.equal(BAND_MIN_DAYS[key], min, `band ${key}`);
    assert.equal(bandIsDue(key), min >= FOLLOW_UP_AFTER_DAYS, `band ${key} due`);
  }
  const dated = Object.entries(BAND_MIN_DAYS).filter(([, v]) => v != null).map(([k]) => k).sort();
  assert.deepEqual(dated, bands.map(([k]) => k).sort(), 'no extra dated band on either side');
});
