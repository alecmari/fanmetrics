'use strict';

// fix16 corrections-r1-8 / r2-5: the roster memo's data fingerprint must
// change on any Correct, Undo, or a reader-side edition apply that only
// changes corrections rows; otherwise the roster prints the superseded number
// for up to MEMO_TTL_MS while the dashboard on the same screen is current.

const test = require('node:test');
const assert = require('node:assert/strict');
const { A, day, freshDb, seedArtist, seedReading } = require('./_fix16-corrections-db.cjs');
const tools = require('../electron/v2/write-models/data-tools');
const { rosterFor } = require('../electron/v2/read-models/workspace-read-model');

const now = new Date().toISOString();
function val(db) {
  const a = rosterFor(db, { now }).artists.find((x) => x.id === A);
  const r = a && a.followers.rows.find((x) => x.platformKey === 'instagram');
  return r ? r.passport.value.n : null;
}

test('Correct and Undo show at once through the memoised roster', async () => {
  const db = freshDb();
  seedArtist(db);
  for (let k = 20; k >= 0; k--) seedReading(db, { date: day(k), followers: 5000 + (20 - k) * 10 });
  assert.equal(val(db), 5200);
  const r = await tools.correctNumber({ accountId: A, platformKey: 'instagram', metric: 'followers', subjectDate: day(0), correctedValue: 9999 });
  assert.equal(r.ok, true);
  assert.equal(val(db), 9999, 'the correction shows on the next roster read');
  assert.equal((await tools.undoCorrection({ id: r.id })).ok, true);
  assert.equal(val(db), 5200, 'the undo shows on the next roster read');
});

test('an edition apply that only rewrites corrections (snapshots re-inserted identical) refreshes the roster', () => {
  const db = freshDb();
  seedArtist(db);
  for (let k = 20; k >= 0; k--) seedReading(db, { date: day(k), followers: 5000 + (20 - k) * 10 });
  assert.equal(val(db), 5200);
  // What the reader's artist-partition apply does: replace the partition's
  // rows. Snapshots come back byte-identical; corrections gain a row.
  const rows = db.prepare('SELECT * FROM daily_snapshots WHERE account_id = ?').all(A);
  db.exec('BEGIN');
  db.prepare('DELETE FROM daily_snapshots WHERE account_id = ?').run(A);
  for (const row of rows) {
    const cols = Object.keys(row);
    db.prepare(`INSERT INTO daily_snapshots (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => row[c]));
  }
  db.prepare(`INSERT INTO corrections (kind, account_id, platform_key, metric, subject_date, original_value, corrected_value, created_at)
    VALUES ('value', ?, 'instagram', 'followers', ?, 5200, 7777, ?)`).run(A, day(0), now);
  db.exec('COMMIT');
  assert.equal(val(db), 7777);
  db.prepare('UPDATE corrections SET reverted_at = ?, reverted_by = ?').run(now, 'owner');
  assert.equal(val(db), 5200, 'a reverted_at stamped by an apply also refreshes it');
});
