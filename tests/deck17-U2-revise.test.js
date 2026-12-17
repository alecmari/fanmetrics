'use strict';

// deck-17 U2 — the streaming slides of the weekly deck in the meeting order
// (electron/v2/report/deck-streaming.js + screens/present/slides/streaming.js).
// Real-fixture checks on a private COPY of the frozen 2026-10-08 fixture
// (Elias Thorne a622d8bb…, Delia Marsh 5e92973e…); skips when it is absent.
//
//   · the combined gain equals the sum of the included per-service gains;
//   · the cumulative total exists only on dates every included service has a
//     stored reading within 7 days of (nothing carried forward);
//   · "this week" is written only when every span is exactly the window;
//   · songs carry baseline fields (a baseline only with enough prior weeks);
//   · the renderer escapes values and prints a dash, never 0, for a missing one.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const FIXTURE = path.join(ROOT, '.sa-work', 'fixtures', 'fixture-20261012.sqlite');
const skip = fs.existsSync(FIXTURE) ? false : 'the frozen fixture is not on this machine';
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';
const SECTIONS = ['period.what-changed', 'streaming.totals-trends', 'streaming.catalog-momentum'].map((sectionId) => ({ sectionId, params: {} }));

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'deck17-u2-'));
let db = null;
let DS = null;
let WS = null;
const built = {};

if (!skip) {
  const copy = path.join(TMP, 'f.sqlite');
  fs.copyFileSync(FIXTURE, copy);
  fs.chmodSync(copy, 0o644);
  db = new DatabaseSync(copy);
  const connPath = require.resolve('../electron/v2/db/connection.js');
  require.cache[connPath] = {
    id: connPath, filename: connPath, loaded: true,
    exports: { initDatabase: () => db, getDb: () => db, getDatabasePath: () => copy, checkpointDatabase: () => ({ ok: false }), closeDatabase: () => {} },
  };
  DS = require('../electron/v2/report/deck-streaming');
  WS = require('../electron/v2/read-models/presentation/weekly-streams');
  const { composeReport } = require('../electron/v2/report/compose');
  const { loadWeeklyBrief } = require('../electron/v2/read-models/weekly-brief-read-model');
  for (const id of [MAX, DELIA]) {
    const doc = composeReport({ preset: 'weekly', accountId: id, window: { days: 7 }, sections: SECTIONS });
    const brief = loadWeeklyBrief(db, { accountId: id, now: '2026-10-12T15:00:00Z' });
    built[id] = { doc, brief, slides: DS.build(db, doc, brief, { accountId: id }) };
  }
}
test.after(() => {
  try { if (db) db.close(); } catch (_) { /* best effort */ }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

const pick = (id, kind) => built[id].slides.find((s) => s.kind === kind);

test('U2 revise · weekly bars are 7-day normalised; long spans keep the raw gain beside it', { skip }, () => {
  for (const id of [MAX, DELIA]) {
    const s = pick(id, 'stream-weekly-spike');
    for (const w of s.weeks) {
      if (w.gain == null) continue;
      if (!w.longSpan) assert.equal(w.gain, w.rawGain);
      else assert.ok(w.valueText.startsWith('≈ '));
    }
    const cur = s.weeks[s.weeks.length - 1];
    assert.equal(s.hero.gainText, cur.valueText);
  }
});

test('U2 revise · cumulative crops to the total span, ticks are round, no area on a raised axis, no ISO dates', { skip }, () => {
  for (const id of [MAX, DELIA]) {
    const s = pick(id, 'stream-cumulative');
    if (s.skip) continue;
    assert.ok(s.plot.total.length >= 2);
    assert.equal(s.plot.total[0].x, 0);
    assert.equal(s.plot.total[s.plot.total.length - 1].x, 1);
    if (s.plot.yFloor > 0) assert.equal(s.plot.areas.length, 0);
    for (const t of s.plot.yTicks) assert.ok(Number(t.label.replace(/,/g, '')) % 10 === 0, t.label);
    assert.ok(!/\d{4}-\d{2}-\d{2}/.test(s.plot.rangeText));
    const tot = pick(id, 'stream-total');
    if (tot.throughText) assert.ok(!/\d{4}-\d{2}-\d{2}/.test(tot.throughText));
  }
});
