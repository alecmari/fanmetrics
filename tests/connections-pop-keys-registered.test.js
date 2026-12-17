'use strict';

// 2026-09-30: the legacy Connections cards (still rendered on Settings ›
// Connections & keys through screens/connections/view.js) emit seven `conn:*`
// ⓘ keys whose content lives in screens/connections/pop-keys.js. Nothing
// imported that module, so every one of those ⓘ opened nothing — the sentence
// explaining why a number is absent was unreachable. Loading the view must
// register all seven.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

const KEYS = [
  'conn:thresholds', 'conn:cadence', 'conn:freshness-gate', 'conn:peer-dedup',
  'conn:coverage', 'conn:framing', 'conn:meter',
];

test('loading the Connections view registers every conn:* ⓘ key it emits', async () => {
  const pop = await import(rendererUrl('components/popover-content.js'));
  await import(rendererUrl('screens/connections/view.js'));
  for (const key of KEYS) {
    assert.equal(pop.hasPopKey(key), true, `${key} is not registered`);
  }
});
