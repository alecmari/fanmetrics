'use strict';

// fix16 corrections-r2-1: removing a platform account deletes its corrections.
// Before the fix the ledger row stayed behind, and a NEW account added under
// the reused compound key (nextCompoundKey reuses the lowest free `_N`)
// printed the old corrected number as its own, marked "corrected".

const test = require('node:test');
const assert = require('node:assert/strict');
const { A, day, freshDb, seedArtist, seedReading } = require('./_fix16-corrections-db.cjs');
const tools = require('../electron/v2/write-models/data-tools');
const accounts = require('../electron/v2/write-models/accounts');
const { loadRoster } = require('../electron/v2/read-models/workspace-read-model');

function rosterRow(db, pk) {
  const a = loadRoster(db, { now: new Date().toISOString() }).artists.find((x) => x.id === A);
  return a && a.followers.rows.find((x) => x.platformKey === pk);
}

for (const PK of ['instagram', 'instagram_2']) {
  test(`removing ${PK} drops its corrections; a new account on the reused key shows its own reading`, async () => {
    const db = freshDb();
    if (PK !== 'instagram') seedArtist(db, { username: 'main' });
    seedArtist(db, { platformKey: PK, username: 'old_handle' });
    for (let k = 5; k >= 0; k--) seedReading(db, { platformKey: PK, date: day(k), followers: 5000 + (5 - k) * 10 });
    const r = await tools.correctNumber({ accountId: A, platformKey: PK, metric: 'followers', subjectDate: day(0), correctedValue: 9999 });
    assert.equal(r.ok, true);
    assert.equal(rosterRow(db, PK).passport.value.n, 9999);

    const purge = accounts.purgePlatformData({ accountId: A, platformKey: PK });
    assert.equal(purge.ok, true);
    assert.equal(purge.corrections, 1, 'the purge reports the removed correction');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM corrections WHERE account_id = ? AND platform_key = ?').get(A, PK).n, 0);

    seedArtist(db, { platformKey: PK, username: 'new_handle' });
    for (let k = 5; k >= 0; k--) seedReading(db, { platformKey: PK, date: day(k), followers: 120 + (5 - k) });
    const row = rosterRow(db, PK);
    assert.equal(row.passport.value.n, 125, 'the new account prints its own stored reading');
    assert.ok(!row.passport.corrected, 'and is not marked corrected');
  });
}
