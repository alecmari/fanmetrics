'use strict';

// fix16 corrections-r1-1 / r2-2: the Present deck draws its series from the
// stored readings; those reads must go through the corrections seam so the
// hero chart and the slide's "this week" change use the corrected cell, the
// same number the headline prints. Undo restores the stored reading.

const test = require('node:test');
const assert = require('node:assert/strict');
const { A, day, freshDb, seedArtist, seedReading } = require('./_fix16-corrections-db.cjs');
const tools = require('../electron/v2/write-models/data-tools');
const { buildDeck } = require('../electron/v2/report/deck');

function pointsOn(deck, date) {
  const hits = [];
  const walk = (o) => {
    if (Array.isArray(o)) o.forEach(walk);
    else if (o && typeof o === 'object') {
      if (o.date === date && 'value' in o) hits.push(o);
      Object.values(o).forEach(walk);
    }
  };
  walk(deck);
  return hits;
}

test('deck series read the corrected value of a corrected day, and undo restores it', async () => {
  const db = freshDb();
  seedArtist(db);
  for (let k = 40; k >= 0; k--) seedReading(db, { date: day(k), followers: k === 3 ? 0 : 5000 + (40 - k) * 10 });
  const bad = day(3);
  const r = await tools.correctNumber({ accountId: A, platformKey: 'instagram', metric: 'followers', subjectDate: bad, correctedValue: 5370 });
  assert.equal(r.ok, true);

  const deck = buildDeck(db, { ok: true }, { accountId: A });
  const hits = pointsOn(deck, bad);
  assert.ok(hits.length >= 2, 'the hero chart and the roster series both carry the corrected day');
  for (const h of hits) {
    assert.equal(h.value, 5370, 'a deck point shows the corrected value, never the stored 0');
    assert.equal(h.corrected, true, 'the point is marked corrected');
  }
  const followers = deck.slides.find((s) => s.kind === 'followers');
  assert.ok(followers && !JSON.stringify(followers).includes('-5340') && !JSON.stringify(followers).includes('−5,340'),
    'the slide prints no false drop from the uncorrected 0');

  const id = db.prepare("SELECT id FROM corrections WHERE reverted_at IS NULL").get().id;
  assert.equal((await tools.undoCorrection({ id })).ok, true);
  const after = pointsOn(buildDeck(db, { ok: true }, { accountId: A }), bad);
  for (const h of after) {
    assert.equal(h.value, 0, 'undo restores the stored reading in the deck');
    assert.equal(h.corrected, undefined);
  }
});
