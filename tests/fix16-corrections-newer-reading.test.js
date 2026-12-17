'use strict';

// fix16 corrections-r1-5: a same-day recapture after a correction updates the
// stored row in place; the correction keeps applying (never auto-reverted),
// but the ledger listing now reports the newer stored reading so the About
// card can say "a newer reading (N) was captured after this correction".

const test = require('node:test');
const assert = require('node:assert/strict');
const { A, day, freshDb, seedArtist, seedReading } = require('./_fix16-corrections-db.cjs');
const tools = require('../electron/v2/write-models/data-tools');

test('a capture after the correction is reported as newerReading; an unchanged one is not', async () => {
  const db = freshDb();
  seedArtist(db);
  seedReading(db, { date: day(0), followers: 5200, scrapedAt: '2000-01-01T08:00:00.000Z' });
  const r = await tools.correctNumber({ accountId: A, platformKey: 'instagram', metric: 'followers', subjectDate: day(0), correctedValue: 5300 });
  assert.equal(r.ok, true);
  let row = tools.listValueCorrections({ accountId: A }).rows[0];
  assert.equal(row.newerReading, null, 'nothing newer yet');

  const later = new Date(Date.now() + 60000).toISOString();
  db.prepare('UPDATE daily_snapshots SET followers = 5321, scraped_at = ? WHERE account_id = ? AND snapshot_date = ?').run(later, A, day(0));
  row = tools.listValueCorrections({ accountId: A }).rows[0];
  assert.deepEqual(row.newerReading, { value: 5321, capturedAt: later });
  assert.equal(row.originalValue, 5200, 'the ledger original is unchanged');

  // A recapture that returned the same stored value is not news.
  db.prepare('UPDATE daily_snapshots SET followers = 5200 WHERE account_id = ? AND snapshot_date = ?').run(A, day(0));
  assert.equal(tools.listValueCorrections({ accountId: A }).rows[0].newerReading, null);

  // Undone corrections carry no signal.
  db.prepare('UPDATE daily_snapshots SET followers = 5321 WHERE account_id = ? AND snapshot_date = ?').run(A, day(0));
  await tools.undoCorrection({ id: r.id });
  assert.equal(tools.listValueCorrections({ accountId: A }).rows[0].newerReading, null);
});
