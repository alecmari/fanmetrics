'use strict';

// numbers-17 F-U2 — real-fixture parity: the weekly brief's streams_total and the
// Music catalog's combinedLifetime are the same figure for both artists
// (Elias Thorne: 368,964 across 6 services, the handed-off YouTube lane folded
// once). Read-only open of the frozen 2026-10-08 fixture; skips when absent.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const FIXTURE = path.resolve(__dirname, '..', '.sa-work', 'fixtures', 'fixture-20261012.sqlite');
const skip = fs.existsSync(FIXTURE) ? false : 'the frozen fixture is not on this machine';
let db = null;
let B = null;
let DRM = null;
if (!skip) {
  db = new DatabaseSync(FIXTURE, { readOnly: true });
  // The read models reach the DB through the connection singleton: point it at
  // the read-only fixture BEFORE anything loads it.
  const connPath = require.resolve('../electron/v2/db/connection.js');
  require.cache[connPath] = {
    id: connPath, filename: connPath, loaded: true,
    exports: { initDatabase: () => db, getDb: () => db, getDatabasePath: () => FIXTURE, checkpointDatabase: () => ({ ok: false }), closeDatabase: () => {} },
  };
  B = require('../electron/v2/read-models/weekly-brief-read-model');
  DRM = require('../electron/v2/read-models/discography-read-model');
}
const streamsTotal = (b) => b.ledger.find((r) => r.key === 'streams_total');
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';

test('fixture · brief streams_total.latest equals the catalog combinedLifetime for both artists (Elias: 368,964 across 6 services)',
  { skip }, () => {
    try {
      for (const id of [MAX, DELIA]) {
        const brief = B.loadWeeklyBrief(db, { accountId: id, now: '2026-10-12T15:00:00Z' });
        const tot = streamsTotal(brief);
        const cat = DRM.loadDiscography(id, {}).summary[0].combinedLifetime;
        assert.ok(tot && cat, id);
        assert.equal(tot.latest, cat.value, `${id}: brief total = catalog combinedLifetime`);
        assert.equal(tot.lifetime.value, cat.value);
        assert.equal(tot.lifetime.services, cat.services);
        // the brief's per-service rows add up to the same total
        const life = brief.ledger.filter((r) => r.kind === 'streams_platform').reduce((a, r) => a + r.lifetime.value, 0);
        assert.equal(life, cat.value, `${id}: per-service lifetimes add up`);
      }
      const max = streamsTotal(B.loadWeeklyBrief(db, { accountId: MAX, now: '2026-10-12T15:00:00Z' }));
      assert.equal(max.lifetime.value, 368964);
      assert.ok(max.lifetime.text.startsWith('\u2248\u2009368,964'), max.lifetime.text); // includes YouTube Music
      assert.match(max.lifetime.text, /368,964 streams across 6 services/);
      assert.match(max.lifetime.text, /SoundCloud 5 of 10 tracks through May 25/);
    } finally {
      // the connection stays on the read-only fixture for the rest of this file
    }
  });

process.on('exit', () => { try { if (db) db.close(); } catch (_) {} });
