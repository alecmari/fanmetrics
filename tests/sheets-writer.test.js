// Unit tests for electron/sheets-writer.js (Bug 6.6).
//
// 2026-09-25 optimize-16 w2pre (unit 2.12, decision 17): the writer no longer
// builds rows. buildRows / _safeInt (absent written as 0, a cross-platform
// "totals" cell), buildListenerRows / buildStreamRows / _sumCells (a "Total"
// of listeners + subscribers + plays, and of every service), _upsertRows and
// _yyyyMmDd (the retired Followers / Streams / Posts upserts) were removed
// with their tests. Kept: _colLetter and the honest numeric cell. Added: the
// writer's own refusal of a Total column, the text-cell neutraliser and the
// mirror grid. The atomic write is pinned in
// tests/sheets-writer-atomic-replace.test.js and
// tests/hardening-h5-sheets-durability.test.js.

const { test } = require('node:test');
const assert = require('node:assert');

const writer = require('../electron/sheets-writer');
const { __test, mirrorGrid } = writer;
const { _colLetter, _numOrBlank, _textCell, _assertHonestTab } = __test;

test('_colLetter: 1→A, 26→Z, 27→AA, 52→AZ, 53→BA', () => {
  assert.equal(_colLetter(1), 'A');
  assert.equal(_colLetter(26), 'Z');
  assert.equal(_colLetter(27), 'AA');
  assert.equal(_colLetter(52), 'AZ');
  assert.equal(_colLetter(53), 'BA');
});

test('_numOrBlank: absent → blank, real 0 kept, never a fabricated 0', () => {
  assert.equal(_numOrBlank(null), '');
  assert.equal(_numOrBlank(undefined), '');
  assert.equal(_numOrBlank(''), '');
  assert.equal(_numOrBlank(NaN), '');
  assert.equal(_numOrBlank(0), 0);      // a measured 0 is real, kept
  assert.equal(_numOrBlank(5.6), 6);
  assert.equal(_numOrBlank('42'), 42);
});

test('_textCell: a caption that looks like a formula is written as text, never evaluated', () => {
  assert.equal(_textCell('=IMPORTXML("https://x", "//a")'), '\'=IMPORTXML("https://x", "//a")');
  assert.equal(_textCell('+1 555'), "'+1 555");
  assert.equal(_textCell('-great show'), "'-great show");
  assert.equal(_textCell('@mrsynthman'), "'@mrsynthman");
  assert.equal(_textCell('plain caption'), 'plain caption');
  assert.equal(_textCell(null), '');
});

test('mirrorGrid: header then rows; null cells become blanks (never 0)', () => {
  const grid = mirrorGrid({ name: 'T', header: ['Week ends', 'Value'], rows: [['2026-09-21', 5], ['2026-09-14', null]] });
  assert.deepEqual(grid, [['Week ends', 'Value'], ['2026-09-21', 5], ['2026-09-14', '']]);
  assert.deepEqual(mirrorGrid({ name: 'Read me', header: null, rows: [['a'], ['b']] }), [['a'], ['b']]);
});

test('_assertHonestTab: a Total column or a row that does not fit its header is refused', () => {
  assert.throws(() => _assertHonestTab({ name: 'X', header: ['Week', 'Total'], rows: [] }), /Total column/);
  assert.throws(() => _assertHonestTab({ name: 'X', header: ['Week', 'Totals'], rows: [] }), /Total column/);
  assert.throws(() => _assertHonestTab({ name: 'X', header: ['Week', 'Value'], rows: [['a']] }), /row 2 does not match/);
  assert.doesNotThrow(() => _assertHonestTab({ name: 'X', header: ['Week', 'Value'], rows: [['a', '']] }));
});

test('syncMirror refuses a Total tab BEFORE any network call', async () => {
  await assert.rejects(
    writer.syncMirror({ serviceAccountJsonPath: '/does/not/exist.json', spreadsheetId: 'S', tabs: [{ name: 'Bad', header: ['Total'], rows: [] }] }),
    /refusing to write "Bad": it has a Total column/,
  );
});

test('syncMirror with no tabs is a no-op (no client, no write)', async () => {
  assert.deepEqual(await writer.syncMirror({ serviceAccountJsonPath: '/does/not/exist.json', spreadsheetId: 'S', tabs: [] }), { ok: true, tabs: [] });
});

test('the retired builders are gone from the public API', () => {
  for (const k of ['buildRows', 'buildListenerRows', 'buildStreamRows', 'syncFollowersOverview', 'syncListenersView', 'ensureSchema']) {
    assert.equal(writer[k], undefined, k);
  }
  assert.equal(__test._safeInt, undefined);
  assert.equal(__test._sumCells, undefined);
});
