'use strict';

// tests/s9-final-geo-canonical.test.js — S9 final-QA P1-3, THE GEO DOUBLE COUNT.
//
// THE DEFECT, as it reached the page: the Report's geography table ranked
// thirty-five countries and printed the United States TWICE — "United States
// 15,217" on one line and "US 1,256" on another — with every share percentage
// on the table computed off the inflated row count.
//
// THE CAUSE was one line in `_poolGeo` (electron/v2/read-models/
// audience-read-model.js). Pooling a country across platforms keyed on
// `name.toLowerCase()`, and platforms do not agree on what the name field
// holds: Amazon writes the ISO-2 code as BOTH code and name (code='US',
// name='US'), Apple writes ISO-3 with a display name (code='USA',
// name='United States'), Spotify writes proper names only. Two rows for one
// country hashed to two keys and were pooled as two countries.
//
// THE SUM WAS NEVER THE BUG. `_poolGeo` has always ADDED listeners across
// platforms — that is what pooling means here and it is the semantic the
// existing suite pins. What was wrong, and all that changed, is the IDENTITY
// the sums are grouped by. These tests pin exactly that distinction: the
// merged row's total must be the SUM of the variants, not one of them, and not
// the two of them side by side.
//
// THE FIX IS AT THE LOWEST SHARED POINT (E-9), so every door gets it:
//   · `_poolGeo` serves the Report's geo block AND the live pooled Audience
//     screen, so both are correct from one change.
//   · Renderer-side, the second, private country merger in
//     screens/data/export/adapter.js is DELETED; the audience profile and the
//     "Geo" spreadsheet sheet (which never canonicalised at all) now both go
//     through adapters/country-codes.js — ONE renderer implementation.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 's9-geo-canon-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, closeDatabase } = require(path.join(ROOT, 'electron/v2/db/index'));
const { upsertAccount } = require(path.join(ROOT, 'electron/v2/write-models/accounts'));
const { upsertAudienceGeo } = require(path.join(ROOT, 'electron/v2/write-models/audience'));
const { loadPooled } = require(path.join(ROOT, 'electron/v2/read-models/audience-read-model'));

let _n = 0;
function freshDb() {
  closeDatabase();
  _n++;
  return bootstrap(path.join(TEST_BASE, `geo-${_n}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* already closed */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* gone */ }
});

// ═══════════════════════════════════════════════════════════════════════════
// 1 · THE READ MODEL — one country, one ranked row
// ═══════════════════════════════════════════════════════════════════════════

test('P1-3: three platforms spelling one country three ways pool into ONE row', () => {
  freshDb();
  upsertAccount({ id: 'acc-canon', name: 'Canon Artist' });
  // The exact three shapes the platforms emit, and the exact defect from the
  // page: a large "United States" row and a small "US" row, ranked separately.
  upsertAudienceGeo({ accountId: 'acc-canon', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', scope: 'country', code: 'USA', name: 'United States', listeners: 15217 });
  upsertAudienceGeo({ accountId: 'acc-canon', platformKey: 'amazon', capturedAt: '2026-06-01T00:00:00Z', scope: 'country', code: 'US', name: 'US', listeners: 1256 });
  upsertAudienceGeo({ accountId: 'acc-canon', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', scope: 'country', code: null, name: 'United States', listeners: 400 });

  const vm = loadPooled('acc-canon');
  const us = vm.geo.countries.filter((c) => c.code === 'US' || /united states|^us$/i.test(c.name || ''));
  assert.strictEqual(us.length, 1,
    'one country must produce one ranked row — got: '
    + JSON.stringify(vm.geo.countries.map((c) => [c.name, c.listeners])));
  // The proven semantic, unchanged: pooling ADDS. This is the assertion that
  // would catch a "fix" that silently switched to preferring one variant.
  assert.strictEqual(us[0].listeners, 15217 + 1256 + 400,
    'the merged row is the SUM of the variants, not one of them');
  assert.strictEqual(us[0].name, 'United States',
    'and it prints under one canonical spelling — the world map keys its shapes '
    + 'on these names, so two spellings light two countries or none');
  assert.strictEqual(us[0].code, 'US');
});

test('P1-3: a country nobody can resolve keeps its own row and its own name', () => {
  freshDb();
  upsertAccount({ id: 'acc-unknown', name: 'Unknown Artist' });
  upsertAudienceGeo({ accountId: 'acc-unknown', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', scope: 'country', code: 'ZZZ', name: 'Elbonia', listeners: 12 });
  upsertAudienceGeo({ accountId: 'acc-unknown', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', scope: 'country', code: 'ZZZ', name: 'Elbonia', listeners: 8 });

  const vm = loadPooled('acc-unknown');
  const rows = vm.geo.countries.filter((c) => /elbonia/i.test(c.name || ''));
  assert.strictEqual(rows.length, 1,
    'unresolved rows still merge on their own normalized name — unrecognised is '
    + 'not a licence to double-count either');
  assert.strictEqual(rows[0].listeners, 20);
  assert.strictEqual(rows[0].name, 'Elbonia',
    'and it is NEVER renamed to a guess: an unknown country keeps what the '
    + 'platform said');
});

test('P1-3: two genuinely different countries are still two rows', () => {
  freshDb();
  upsertAccount({ id: 'acc-two', name: 'Two Artist' });
  upsertAudienceGeo({ accountId: 'acc-two', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', scope: 'country', code: 'USA', name: 'United States', listeners: 100 });
  upsertAudienceGeo({ accountId: 'acc-two', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', scope: 'country', code: 'GBR', name: 'United Kingdom', listeners: 90 });

  const vm = loadPooled('acc-two');
  const codes = vm.geo.countries.map((c) => c.code).sort();
  assert.deepStrictEqual(codes, ['GB', 'US'],
    'canonicalising identity must not collapse neighbours that merely read alike');
});

// ═══════════════════════════════════════════════════════════════════════════
// 2 · THE RENDERER — one merger, and both doors go through it
// ═══════════════════════════════════════════════════════════════════════════




test('P1-3: the shared merger sums the variants and states shares off the merged total', async () => {
  const { canonicalizeCountries } = await import(
    'file://' + path.join(ROOT, 'renderer/social/adapters/country-codes.js')
  );
  const rows = canonicalizeCountries([
    { code: 'USA', name: 'United States', listeners: 60, activeListeners: 30 },
    { code: 'US', name: 'US', listeners: 20, activeListeners: 5 },
    { code: 'GBR', name: 'United Kingdom', listeners: 20, activeListeners: null },
  ]);
  assert.strictEqual(rows.length, 2, 'two countries, not three');
  const us = rows.find((r) => r.code === 'US');
  assert.strictEqual(us.listeners, 80, 'listeners SUM across the variants');
  assert.strictEqual(us.sharePct, 80,
    'and the share is computed off the MERGED denominator (80 of 100), never off '
    + 'a pre-merge total that counted the country twice');
  assert.strictEqual(us.activePct, 43.8,
    'active % is recomputed from the summed active listeners (35/80) — averaging '
    + "two platforms' percentages is not a percentage of anything");
  const gb = rows.find((r) => r.code === 'GB');
  assert.strictEqual(gb.activePct, null,
    'and a country with no captured active count says so rather than printing 0');
});
