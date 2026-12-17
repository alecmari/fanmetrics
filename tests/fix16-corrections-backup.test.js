'use strict';

// fix16 corrections-r1-7: Correct a number / Undo keep at most ONE full
// pre-fix database copy per local day (they never rewrite a stored reading;
// the ledger is the row-level journal). Before the fix every click took a
// full copy (310 MB on the owner's Mac, kept 90 days).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { A, day, freshDb, seedArtist, seedReading } = require('./_fix16-corrections-db.cjs');
const tools = require('../electron/v2/write-models/data-tools');
const { getDatabasePath } = require('../electron/v2/db/index');
const { PRE_FIX_FILE_RE } = require('../electron/v2/db/backup');

const preFix = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => PRE_FIX_FILE_RE.test(n)) : []);

test('five corrections and five undos on one day keep one pre-fix copy', async () => {
  const db = freshDb();
  seedArtist(db);
  seedReading(db, { date: day(1), followers: 100 });
  const dir = path.join(path.dirname(getDatabasePath()), 'backups');
  const paths = new Set();
  for (let i = 0; i < 5; i++) {
    const r = await tools.correctNumber({ accountId: A, platformKey: 'instagram', metric: 'followers', subjectDate: day(1), correctedValue: 200 + i });
    assert.equal(r.ok, true);
    paths.add(r.backupPath);
    assert.equal((await tools.undoCorrection({ id: r.id })).ok, true);
  }
  assert.equal(preFix(dir).length, 1, 'one full copy for the day');
  assert.equal(paths.size, 1, 'every correction names the same restore point');
  assert.ok(fs.existsSync([...paths][0]));
});

test("a pre-fix copy from an earlier day is not reused", async () => {
  const db = freshDb();
  seedArtist(db);
  seedReading(db, { date: day(1), followers: 100 });
  const dir = path.join(path.dirname(getDatabasePath()), 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const old = path.join(dir, '20200101-120000-pre-fix.sqlite');
  db.exec(`VACUUM INTO '${old.replace(/'/g, "''")}'`);
  const r = await tools.correctNumber({ accountId: A, platformKey: 'instagram', metric: 'followers', subjectDate: day(1), correctedValue: 300 });
  assert.equal(r.ok, true);
  assert.notEqual(r.backupPath, old, 'today takes its own copy');
  assert.ok(fs.existsSync(r.backupPath));
});
