'use strict';

// numbers-17 U6 revision 2 — the critic's repros, kept. The catalog-momentum
// section must DRAW gains through the real print renderer; the release slide
// shares the one streaming definition (stale / restated / first-reading); the
// Spotify cross-check carries no internal ids; a non-7-day span carries a rate.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { CLONE_FIXTURE } = require('./_clone-fixture.cjs');
const HAVE = fs.existsSync(CLONE_FIXTURE);
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'numbers17-u6r2-'));
test.after(() => { try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

async function withFixture(fn) {
  require.cache[require.resolve('electron')] = {
    id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
    exports: { app: { getPath: () => TEST_BASE } },
  };
  const { bootstrap, closeDatabase, getDb: getDatabase } = require('../electron/v2/db/index');
  const { DatabaseSync } = require('node:sqlite');
  const copy = path.join(TEST_BASE, 'fx.sqlite');
  if (!fs.existsSync(copy)) {
    const src = new DatabaseSync(CLONE_FIXTURE, { readOnly: true });
    try { src.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`); } finally { src.close(); }
  }
  closeDatabase();
  bootstrap(copy);
  try { return await fn(getDatabase); } finally { closeDatabase(); }
}

test('fixture · catalog momentum draws real gains through the print renderer; no hole, no id leak', { skip: HAVE ? false : 'fixture absent' }, async () => {
  const { renderBlock } = await import('../renderer/social/screens/explore/report/blocks.js');
  await withFixture(() => {
    const S = require('../electron/v2/report/sections/streaming');
    const sec = S.serializeCatalogMomentum(
      { id: 'streaming.catalog-momentum', group: 'streaming', arc: 'x', label: 'C', unit: 'release' },
      { accountId: MAX, params: { windowDays: 7 }, window: { days: 7, start: '2026-09-29', end: '2026-10-05' }, captureClock: '2026-10-05' });
    assert.equal(sec.status, 'ok');
    const bars = sec.blocks.find((b) => b.kind === 'ranked-bars');
    const table = sec.blocks.find((b) => b.kind === 'table');
    assert.ok(bars.data.some((r) => Number.isFinite(r.weekAbs)), 'ranked rows carry the combined gain for the renderer');
    assert.equal(bars.data[0].weekAbs, bars.data[0].combinedGain);
    const barsHtml = renderBlock(bars);
    assert.doesNotMatch(barsHtml, /cannot be drawn/);
    assert.match(barsHtml, /\d[\d,]*/, 'the bars carry figures, not dashes only');
    const tableHtml = renderBlock(table);
    const tds = [...tableHtml.matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map((m) => m[1]);
    assert.ok(tds.some((t) => /^[+−]?\d[\d,]*$/.test(t.trim())), 'the Gained column prints a number');
    // every block the build can draw draws; the only undrawn kind is the new combined block (renderer unit)
    for (const b of sec.blocks.filter((x) => x.kind !== 'streams-combined')) {
      assert.doesNotMatch(renderBlock(b), /cannot be drawn/, b.kind);
    }
    // the cross-check carries value/day/label only
    for (const b of sec.blocks.filter((x) => x.kind === 'streams-combined')) {
      const o = b.data.spotifyOwn7d;
      if (o) {
        assert.equal(o.perLane, undefined);
        assert.doesNotMatch(JSON.stringify(o), /[0-9a-f]{8}-[0-9a-f]{4}-/);
        assert.match(o.label, /Spotify.s own 7-day figure/);
      }
    }
  });
});

test('fixture · release slide uses the shared definition: a stale service is left out, YouTube rows are not both "YouTube Music"', { skip: HAVE ? false : 'fixture absent' }, () => withFixture((getDatabase) => {
  const D = require('../electron/v2/report/deck');
  const slide = D.slideRelease(getDatabase(), { week: { to: '2026-08-20' } }, { accountId: MAX }, { releaseWindowDays: 1500 });
  if (slide.skip) return; // nothing measurable is also honest
  const inc = slide.combined.breakdown.filter((b) => b.included);
  for (const b of inc) assert.ok(b.dataThrough >= '2026-08-13', `${b.platform} is included only while read in the week (${b.dataThrough})`);
  const names = slide.combined.breakdown.map((b) => b.name);
  assert.equal(new Set(names).size, names.length, 'no two services share a name');
  for (const b of slide.combined.breakdown.filter((x) => x.included && x.spanDays !== 7)) {
    assert.match(b.perWeekText || '', /per 7 days/, 'a non-7-day span carries its rate');
  }
}));

test('release slide · restated is worded, the singular is singular', () => {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE releases (id TEXT, account_id TEXT, title TEXT, release_type TEXT, release_date TEXT);
    CREATE TABLE release_metric_points (release_id TEXT, platform_key TEXT, captured_at TEXT, streams INTEGER);`);
  db.prepare('INSERT INTO releases VALUES (?,?,?,?,?)').run('r1', 'a', 'Tiny', 'single', '2026-09-20');
  const ins = db.prepare('INSERT INTO release_metric_points VALUES (?,?,?,?)');
  ins.run('r1', 'spotify', '2026-09-28T10:00:00Z', 100); ins.run('r1', 'spotify', '2026-10-05T10:00:00Z', 101);
  const D = require('../electron/v2/report/deck');
  const slide = D.slideRelease(db, { week: { to: '2026-10-05' } }, { accountId: 'a' }, {});
  assert.equal(slide.skip, undefined);
  assert.match(slide.services[0].lastText, /^\+1 stream,/);
  assert.match(slide.headline, /we got \+1 stream across 1 service/);
});
