'use strict';

// 2026-09-24 optimize-16 (U21) — Apple demographics / geo window labels.
//
// The Apple shaper reads country geo, city geo and demographics from windows
// chosen independently of the account block (countries prefer `ltd`) and names
// them in payload.signals.tagged.{countriesWindow,citiesWindow,demographicsWindow}.
// sync-import used to stamp every one of those rows with the account block's
// window (`l28`). These tests pin: tagged windows are written as-is, untagged
// payloads keep the old behaviour, and the audience read model buckets the
// relabelled rows under their true window.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-u21-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertAudienceGeo } = require('../electron/v2/write-models/audience');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import');
const { loadAudienceGeo, loadAudienceDemographics, loadPooled } = require('../electron/v2/read-models/audience-read-model');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

let n = 0;
function freshAccount() {
  closeDatabase();
  n++;
  bootstrap(path.join(TEST_BASE, `t-${n}.sqlite`));
  const accountId = `acc-u21-${n}`;
  upsertAccount({ id: accountId, name: 'U21 Artist' });
  return accountId;
}

function applePayload(tagged) {
  return {
    platform: 'apple', kind: 'streaming', source_origin: 'passive',
    artistRef: { id: 'ami:identity:u21', name: 'U21 Artist' },
    capturedAt: '2026-09-19',
    period: { label: 'l28' },
    account: { streams: 1947 },
    geo: {
      countries: [{ code: 'US', name: 'United States', listeners: 9000 }, { code: 'DE', name: 'Germany', listeners: 800 }],
      cities: [{ country: 'US', name: 'Kansas City', listeners: 120 }],
    },
    demographics: { gender: { male: { pct: 60 }, female: { pct: 40 } } },
    releases: [],
    signals: tagged ? { tagged } : {},
  };
}

function importPayload(accountId, payload) {
  const prev = buildSyncPreview(accountId, payload);
  assert.ok(prev.ok && prev.token, `preview ok (${prev.error || ''})`);
  const c = commitSyncImport(accountId, prev.token);
  assert.ok(c.ok, `commit ok ${JSON.stringify(c.errors || [])}`);
  return { prev, c };
}

test('U21: tagged Apple geo + demographics land under the window the shaper read them from', () => {
  const accountId = freshAccount();
  const { prev, c } = importPayload(accountId, applePayload({
    accountWindow: 'l28', countriesWindow: 'ltd', citiesWindow: 'l28', demographicsWindow: 'l56',
  }));
  assert.equal(prev.preview.newGeo, 3, 'preview count unchanged by the split');
  assert.equal(c.detail.geo, 3, 'commit writes every geo row');

  const db = getDb();
  const geo = db.prepare(`SELECT scope, period, COUNT(*) AS n FROM audience_geo
    WHERE account_id = ? AND platform_key = 'apple' GROUP BY scope, period ORDER BY scope`).all(accountId);
  assert.deepEqual(geo.map((r) => ({ ...r })), [
    { scope: 'city', period: 'l28', n: 1 },
    { scope: 'country', period: 'ltd', n: 2 },
  ]);
  const demo = db.prepare(`SELECT DISTINCT period FROM audience_demographics
    WHERE account_id = ? AND platform_key = 'apple'`).all(accountId);
  assert.deepEqual(demo.map((r) => r.period), ['l56']);

  // The account scalar keeps its own window.
  const snap = db.prepare(`SELECT payload_json FROM daily_snapshots
    WHERE account_id = ? AND platform_key = 'apple' AND snapshot_date = '2026-09-19'`).get(accountId);
  assert.equal(JSON.parse(snap.payload_json).window_label, 'l28');
});

test('U21: an untagged payload keeps the old behaviour (account window on every row)', () => {
  const accountId = freshAccount();
  importPayload(accountId, applePayload(null));
  const db = getDb();
  const geoPeriods = db.prepare(`SELECT DISTINCT period FROM audience_geo WHERE account_id = ?`).all(accountId);
  assert.deepEqual(geoPeriods.map((r) => r.period), ['l28']);
  const demoPeriods = db.prepare(`SELECT DISTINCT period FROM audience_demographics WHERE account_id = ?`).all(accountId);
  assert.deepEqual(demoPeriods.map((r) => r.period), ['l28']);
});

test('U21: a malformed tag is ignored, never written as a period', () => {
  const accountId = freshAccount();
  importPayload(accountId, applePayload({ countriesWindow: 'ltd; DROP', demographicsWindow: 42 }));
  const db = getDb();
  const periods = db.prepare(`SELECT DISTINCT period FROM audience_geo WHERE account_id = ? AND scope = 'country'`).all(accountId);
  assert.deepEqual(periods.map((r) => r.period), ['l28']);
  const demo = db.prepare(`SELECT DISTINCT period FROM audience_demographics WHERE account_id = ?`).all(accountId);
  assert.deepEqual(demo.map((r) => r.period), ['l28']);
});

test('U21: read models bucket relabelled Apple rows under their true window', () => {
  const accountId = freshAccount();
  importPayload(accountId, applePayload({ countriesWindow: 'ltd', citiesWindow: 'l28', demographicsWindow: 'l56' }));

  const geoVM = loadAudienceGeo(accountId);
  const apple = geoVM.platforms.find((p) => p.platformKey === 'apple');
  assert.ok(apple, 'apple geo platform present');
  const byScope = Object.fromEntries(apple.scopes.map((s) => [s.scope, s.period]));
  assert.equal(byScope.country, 'ltd');
  assert.equal(byScope.city, 'l28');

  const demoVM = loadAudienceDemographics(accountId);
  const appleDemo = demoVM.platforms.find((p) => p.platformKey === 'apple');
  assert.ok(appleDemo, 'apple demographics platform present');
  assert.ok(appleDemo.dimensions.every((d) => d.period === 'l56'));

  const pooled = loadPooled(accountId);
  const countryChoice = pooled.geo && pooled.geo.periods.find((p) => p.platformKey === 'apple' && p.scope === 'country');
  assert.ok(countryChoice, 'apple country contributes to the pool');
  assert.equal(countryChoice.period, 'ltd', 'pool discloses the true window');
});

test('U21: Apple window vocabulary ranks — a named ltd window beats the unnamed "" period', () => {
  const accountId = freshAccount();
  for (const period of ['', 'ltd']) {
    upsertAudienceGeo({ accountId, platformKey: 'apple', capturedAt: '2026-09-19', period,
      scope: 'country', code: 'US', name: 'United States', listeners: period ? 9000 : 7000, source: 'extension' });
  }
  const pooled = loadPooled(accountId);
  const choice = pooled.geo.periods.find((p) => p.platformKey === 'apple' && p.scope === 'country');
  assert.equal(choice.period, 'ltd');
  assert.deepEqual(choice.alternatePeriods, ['']);
});
