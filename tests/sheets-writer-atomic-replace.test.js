'use strict';

// Stage 3 (hardening, fix #4) — the Followers/Listeners overview tabs must be
// rewritten ATOMICALLY: never clear-then-update (a crash / token expiry /
// network drop in that window left the tab BLANK). _atomicReplaceValues reads
// the previous extent, pads the new grid with blanks to cover it, and issues a
// SINGLE values.update — so a failure leaves the prior content fully intact.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const writer = require('../electron/sheets-writer');
const { _atomicReplaceValues } = writer.__test;

function makeFake({ existing = [], failUpdate = false } = {}) {
  const calls = { get: [], update: [], clear: [] };
  return {
    calls,
    spreadsheets: {
      values: {
        get: async (a) => { calls.get.push(a); return { data: { values: existing } }; },
        update: async (a) => {
          calls.update.push(a);
          if (failUpdate) throw new Error('network dropped mid-update');
          return { data: {} };
        },
        clear: async (a) => { calls.clear.push(a); return { data: {} }; },
      },
    },
  };
}

test('atomic replace never calls values.clear (no blank-tab window)', async () => {
  const fake = makeFake({ existing: [['a', 'b', 'c'], ['1', '2', '3']] });
  await _atomicReplaceValues(fake, 'SHEET', 'Followers', [['x', 'y', 'z']], 'RAW');
  assert.equal(fake.calls.clear.length, 0, 'clear must never be called');
  assert.equal(fake.calls.update.length, 1, 'exactly one atomic update');
});

test('shorter new grid is padded with blanks to overwrite the prior longer extent', async () => {
  // Previous content was 3 rows x 3 cols; new content is 1 row x 2 cols.
  const fake = makeFake({ existing: [['a', 'b', 'c'], ['d', 'e', 'f'], ['g', 'h', 'i']] });
  await _atomicReplaceValues(fake, 'SHEET', 'Listeners', [['x', 'y']], 'USER_ENTERED');
  const sent = fake.calls.update[0].requestBody.values;
  // Padded out to 3 rows x 3 cols (max of new and prev), blanks clearing stale cells.
  assert.equal(sent.length, 3, 'rows padded to previous extent');
  assert.deepEqual(sent[0], ['x', 'y', ''], 'row 0: new values + trailing blank col');
  assert.deepEqual(sent[1], ['', '', ''], 'row 1: fully blanked');
  assert.deepEqual(sent[2], ['', '', ''], 'row 2: fully blanked');
  assert.equal(fake.calls.update[0].range, 'Listeners!A1');
  assert.equal(fake.calls.update[0].valueInputOption, 'USER_ENTERED');
});

test('larger new grid is written as-is (no truncation), still a single update', async () => {
  const fake = makeFake({ existing: [['a', 'b']] });
  const grid = [['1', '2', '3', '4'], ['5', '6', '7', '8'], ['9', '10', '11', '12']];
  await _atomicReplaceValues(fake, 'SHEET', 'Followers', grid, 'RAW');
  const sent = fake.calls.update[0].requestBody.values;
  assert.equal(sent.length, 3);
  assert.equal(sent[0].length, 4);
  assert.deepEqual(sent[2], ['9', '10', '11', '12']);
  assert.equal(fake.calls.clear.length, 0);
});

test('FAILURE INJECTION: an interrupted update leaves the tab intact (clear never ran)', async () => {
  const fake = makeFake({ existing: [['keep', 'me'], ['still', 'here']], failUpdate: true });
  await assert.rejects(
    () => _atomicReplaceValues(fake, 'SHEET', 'Followers', [['new']], 'RAW'),
    /network dropped/,
  );
  // The whole point: because there is no separate clear, a failed update cannot
  // have blanked the tab — the previous content is untouched on the server.
  assert.equal(fake.calls.clear.length, 0, 'no clear means the tab was never blanked');
});

test('fresh tab (no prior values): writes exactly the new grid', async () => {
  const fake = makeFake({ existing: [] });
  await _atomicReplaceValues(fake, 'SHEET', 'Followers', [['only', 'row']], 'RAW');
  assert.deepEqual(fake.calls.update[0].requestBody.values, [['only', 'row']]);
});
