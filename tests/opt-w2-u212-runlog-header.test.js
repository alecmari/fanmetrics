'use strict';

// 2.12 Sheets (2026-09-25 optimize-16 w2pre, orchestrator fix). A Run Log the
// older writer started keeps its header ['Timestamp (UTC)', 'Artist ID',
// 'Artist', 'Kind', 'OK', 'Message']; new rows must land under the right
// headings (the verifier reproduced names under 'Artist ID' and messages
// under 'OK').

const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../electron/sheets-writer.js');

const NEW_ROW = ['2026-09-25T12:00:00Z', 'Elias Thorne', 'posts view', true, 'no posts stored', 'a622d8bb'];

test('a fresh Run Log keeps this writer\'s own order', () => {
  assert.deepEqual(W.runLogRowsFor(null, [NEW_ROW]), [NEW_ROW]);
  assert.deepEqual(W.runLogRowsFor([], [NEW_ROW]), [NEW_ROW]);
  assert.deepEqual(W.runLogRowsFor(W.RUN_LOG_HEADERS, [NEW_ROW]), [NEW_ROW]);
});

test('an older writer\'s header gets each value under its own heading', () => {
  const OLD = ['Timestamp (UTC)', 'Artist ID', 'Artist', 'Kind', 'OK', 'Message'];
  const [row] = W.runLogRowsFor(OLD, [NEW_ROW]);
  const byName = Object.fromEntries(OLD.map((h, i) => [h, row[i]]));
  assert.equal(byName['Timestamp (UTC)'], '2026-09-25T12:00:00Z');
  assert.equal(byName['Artist ID'], 'a622d8bb');
  assert.equal(byName.Artist, 'Elias Thorne');
  assert.equal(byName.Kind, 'posts view');
  assert.equal(byName.OK, true);
  assert.equal(byName.Message, 'no posts stored');
});

test('an unknown column is left blank, never filled with another value', () => {
  const [row] = W.runLogRowsFor(['Timestamp (UTC)', 'Notes', 'Artist'], [NEW_ROW]);
  assert.deepEqual(row, ['2026-09-25T12:00:00Z', '', 'Elias Thorne']);
});
