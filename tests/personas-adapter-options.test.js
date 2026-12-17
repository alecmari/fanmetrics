'use strict';

// loadPersonaOptions hides zero-platform personas from the cross-view selector —
// a persona with no platform accounts can only ever scope to an empty set, so it
// is a dead dropdown row. "All personas" (null) is always present.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function loadAdapter() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'personas-adapter.js'));
}
function mockPersonas(list) {
  globalThis.window = { api: { v2: { personas: { list: async () => ({ personas: list }) } } } };
}
test.after(() => { try { delete globalThis.window; } catch (_) { /* ignore */ } });

test('loadPersonaOptions: All personas + only real (non-empty) personas; the zero-platform persona is hidden', async () => {
  mockPersonas([
    { id: 'p_primary', name: 'Elias Thorne III', isPrimary: true, platformCount: 0, platforms: [] },
    { id: 'p_main', name: 'Elias Thorne', platformCount: 9, platforms: [] },
    { id: 'p_mrp', name: 'MrSynthman', platformCount: 3, platforms: [] },
  ]);
  const { loadPersonaOptions } = await loadAdapter();
  const opts = await loadPersonaOptions('A1');

  assert.deepEqual(opts.map((o) => o.label), ['All personas', 'Elias Thorne', 'MrSynthman'],
    'the zero-platform primary persona is hidden; All + the two real personas remain');
  assert.ok(!opts.some((o) => /no platforms/.test(o.label)), 'no "· no platforms" dead row');
  assert.equal(opts[0].value, null, 'All personas is the null-valued default');
  assert.ok(!opts.some((o) => o.value === 'p_primary'), 'the empty persona id is not selectable');
});

test('loadPersonaOptions: an artist whose only persona is empty → just All personas (selector self-hides at <=1)', async () => {
  mockPersonas([{ id: 'p_only', name: 'Solo', platformCount: 0, platforms: [] }]);
  const { loadPersonaOptions } = await loadAdapter();
  const opts = await loadPersonaOptions('A1');
  assert.deepEqual(opts.map((o) => o.label), ['All personas'],
    'only All remains — renderPersonaSelect hides itself at options.length <= 1');
});
