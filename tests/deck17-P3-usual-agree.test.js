'use strict';

// deck-17 P3 — ONE "usual" rule per measure across the deck.
//
// The week slide ("Moved more than usual": movers and figure cards) and the
// Followers board (slide 13) must give the same verdict for the same account:
// both read the usual.js judge (passport compare.unusual / jumpCheck), and the
// week marker's shaded band is that same judge's usual zone, so the dot sits
// outside every band exactly when the chip says Above / Below usual.
//
// Real-fixture test on the frozen 2026-10-12 fixture, opened read-only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const FIXTURE = path.resolve(__dirname, '..', '.sa-work', 'fixtures', 'fixture-20261012.sqlite');
const skip = fs.existsSync(FIXTURE) ? false : 'the frozen fixture is not on this machine';
const ARTISTS = { max: 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7', delia: '5e92973e-6893-41d2-92bf-581659f7343e' };
const NOW = '2026-10-12T15:00:00Z';

let db = null; let B = null; let F = null; let D = null;
if (!skip) {
  db = new DatabaseSync(FIXTURE, { readOnly: true });
  const connPath = require.resolve('../electron/v2/db/connection.js');
  require.cache[connPath] = {
    id: connPath, filename: connPath, loaded: true,
    exports: { initDatabase: () => db, getDb: () => db, getDatabasePath: () => FIXTURE, checkpointDatabase: () => ({ ok: false }), closeDatabase: () => {} },
  };
  B = require('../electron/v2/read-models/weekly-brief-read-model');
  F = require('../electron/v2/report/deck-followers');
  D = require('../electron/v2/report/deck');
}
process.on('exit', () => { try { if (db) db.close(); } catch (_) { /* best effort */ } });

// The week slide says 'within'; the board says 'usual'. Same verdict.
const same = (v) => (v === 'within' ? 'usual' : v);

function slides(accountId) {
  const brief = B.loadWeeklyBrief(db, { accountId, now: NOW });
  const week = D.slideWeek(brief);
  const out = F.build(db, { ok: true, sections: [] }, brief, { accountId });
  const board = out[0];
  assert.ok(board && Array.isArray(board.rows), 'a followers board');
  return { brief, week, board };
}

for (const [name, id] of Object.entries(ARTISTS)) {
  test(`${name}: every social mover on the week slide carries the board's verdict for its account`, { skip }, () => {
    const { week, board } = slides(id);
    const byKey = new Map(board.rows.map((r) => [r.accountKey, r]));
    let compared = 0;
    for (const m of week.movers) {
      if (!m.accountKey || !byKey.has(m.accountKey)) continue;
      const row = byKey.get(m.accountKey);
      if (!row.verdict) continue;
      compared += 1;
      assert.equal(same(m.verdict), row.verdict, `${m.label}: week slide ${m.verdict} vs board ${row.verdict}`);
      // A mover is picked by the same judge, so it is never "within" the usual.
      assert.notEqual(m.verdict, 'within', `${m.label} is a mover, so it is not a usual week`);
    }
    if (name === 'max') assert.ok(compared >= 2, 'Elias has social movers to compare (Instagram, YouTube)');
  });

  test(`${name}: the week slide's movers are only above/below usual, each with its figure`, { skip }, () => {
    const { week } = slides(id);
    for (const m of week.movers) {
      assert.ok(m.verdict === 'above' || m.verdict === 'below', `${m.label}: ${m.verdict}`);
      assert.ok(m.pctText && m.windowText, `${m.label} carries its figure`);
    }
    assert.equal(week.headline, week.movers.length ? 'Moved more than usual' : 'A steady week');
    if (!week.movers.length) assert.equal(week.calmText, 'Nothing moved outside the usual range');
  });

  test(`${name}: every social figure card agrees with the board, and its dot sits inside a band exactly when it is usual`, { skip }, () => {
    const { brief, week, board } = slides(id);
    const byKey = new Map(board.rows.map((r) => [r.accountKey, r]));
    const rows = (brief.ledger || []).filter((l) => l && typeof l.key === 'string' && l.key.startsWith('social:') && l.passport);
    let compared = 0;
    for (const led of rows) {
      const t = D.tileFrom(led, { role: 'social' });
      const row = byKey.get(t.accountKey);
      if (!t.marker || !row || !row.verdict) continue;
      compared += 1;
      assert.equal(same(t.marker.verdict), row.verdict, `${led.key}: card ${t.marker.verdict} vs board ${row.verdict}`);
      const inBand = (t.marker.bands || []).some((b) => t.marker.atPct >= b.fromPct - 0.6 && t.marker.atPct <= b.toPct + 0.6);
      assert.equal(inBand, t.marker.verdict === 'within', `${led.key}: dot in band ⇔ Usual`);
    }
    assert.ok(compared >= 1, 'at least one social card is compared');
    for (const tile of week.tiles) {
      if (tile.role !== 'social' || !tile.marker) continue;
      const row = byKey.get(tile.accountKey);
      if (row && row.verdict) assert.equal(same(tile.marker.verdict), row.verdict, 'the lead social card agrees with the board');
    }
  });
}
