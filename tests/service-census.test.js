'use strict';

// PLAN-TEAM-SYNC U1: capture-write census (pin 19, registry part) and the
// flag-off owner edition.
//
// A real streaming capture for each of the four services (the recorded replay
// corpus, tests/fixtures/capture-replay/**, run through the shipping shaper and
// sync-import commit) lands on a fresh DB. Every row it inserts or changes must be
//   - service-owned: its table is in SERVICE_TABLES and serviceOf() names the
//     capture's own service, or
//   - a release (releases / release_tracks), which a service edition carries as
//     a ref and the reader ensures (§1.4), or
//   - in an allowlisted LOCAL_ONLY table (never travels, so it cannot leak).
// A table a capture writes that the registry misses fails here.
//
// Flag off (U1 does not switch format 2 on): the owner's whole-artist edition
// still carries every service row, table by table.
//
// Optional live-key pin: SA_LIVE_DB_COPY=<path to a COPY of the live DB> makes
// the last test check every streaming-looking platform key in the copy is a
// SERVICE_PLATFORM_KEYS key. Skipped when unset (CI and agents never read the
// live profile).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'service-census-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  };
} catch (_) { /* not installed */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import');
const shapers = {
  spotify: require('../electron/capture/shapers/spotify'),
  apple: require('../electron/capture/shapers/apple'),
  amazon: require('../electron/capture/shapers/amazon'),
  pandora: require('../electron/capture/shapers/pandora'),
};
const { replayFixtures, toShaperEvent } = require('./helpers/capture-replay-fixtures.js');
const reg = require('../electron/v2/sync/edition-tables');
const build = require('../electron/v2/sync/edition-build');
const { foldStreamingPlatform } = require('../electron/v2/read-models/presentation/platform-registry');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// LOCAL_ONLY tables a streaming commit may touch. Empty today: a capture writes
// only travelling tables. Add a table here only with its reason.
const LOCAL_ALLOW = Object.freeze({});

// Capture-written rows the plan's §1.3 list does not yet place. Each entry is
// a registry gap to resolve before format 2 is switched on (U4); the test
// asserts the gap is still real, so resolving it forces this entry out.
// U4 resolved amazon_album_pitches: it is wholly Amazon's (SERVICE_FIXED_TABLES).
const OPEN_GAPS = Object.freeze({});

const RELEASE_TABLES = new Set(['releases', 'release_tracks']);

function payloadFor(service) {
  const shaper = shapers[service];
  const st = shaper.createState();
  for (const { envelope } of replayFixtures(service)) shaper.shape(toShaperEvent(envelope), st);
  const p = shaper.buildPayload(st);
  p.source_origin = 'passive';
  // The recorded Amazon pitch response holds no albums; one parsed record in the
  // shaper's own output shape exercises the album-pitch write path.
  if (service === 'amazon' && p.signals && Array.isArray(p.signals.pitchAlbums) && !p.signals.pitchAlbums.length) {
    p.signals.pitchAlbums.push({ albumAsin: 'B0YBG8IZHT', albumTitle: 'Census Album', status: 'pitched', pitchDate: '2026-10-01' });
  }
  return p;
}

function artistName(p) {
  return (p.artistRef && p.artistRef.name) || p.artistName || 'Census Artist';
}

let n = 0;
function freshDbFile() {
  closeDatabase();
  n += 1;
  const file = path.join(TEST_BASE, `census-${n}.sqlite`);
  bootstrap(file);
  return file;
}

function userTables(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
}

// table -> Map(json -> count) of every row.
function snapshot(db) {
  const out = new Map();
  for (const t of userTables(db)) {
    const m = new Map();
    for (const r of db.prepare(`SELECT * FROM ${t}`).all()) {
      const k = JSON.stringify(r);
      m.set(k, (m.get(k) || 0) + 1);
    }
    out.set(t, m);
  }
  return out;
}

// Rows present after but not before (inserted or changed), per table.
function changedRows(before, after) {
  const out = new Map();
  for (const [t, m] of after) {
    const b = before.get(t) || new Map();
    const rows = [];
    for (const [k, c] of m) for (let i = (b.get(k) || 0); i < c; i += 1) rows.push(JSON.parse(k));
    if (rows.length) out.set(t, rows);
  }
  return out;
}

const SERVICES = ['spotify', 'apple', 'amazon', 'pandora'];
const results = {};

for (const service of SERVICES) {
  test(`census: a ${service} capture writes only service-owned rows, releases, or allowlisted local rows`, () => {
    freshDbFile();
    const payload = payloadFor(service);
    const accountId = `acc-census-${service}`;
    upsertAccount({ id: accountId, name: artistName(payload) });
    const db = getDb();
    const before = snapshot(db);
    const pv = buildSyncPreview(accountId, payload);
    assert.ok(!pv.error && pv.token, `${service} preview: ${pv.error}`);
    const res = commitSyncImport(accountId, pv.token);
    assert.equal(res.ok, true, JSON.stringify(res.errors));
    const changed = changedRows(before, snapshot(db));
    assert.ok(changed.size > 0, `${service}: the capture wrote nothing`);

    const stray = [];
    const gaps = new Set();
    let owned = 0;
    for (const [t, rows] of changed) {
      if (Object.hasOwn(OPEN_GAPS, t)) { gaps.add(t); continue; }
      if (RELEASE_TABLES.has(t)) continue;
      if (reg.classify(t) === 'LOCAL_ONLY' && Object.hasOwn(LOCAL_ALLOW, t)) continue;
      for (const row of rows) {
        const svc = reg.serviceOf(t, row);
        if (svc === service) { owned += 1; continue; }
        stray.push(`${t} (${reg.classify(t)}) ${reg.SERVICE_TABLES[t] ? `${reg.SERVICE_TABLES[t]}=${row[reg.SERVICE_TABLES[t]]}` : 'not service-split'}`);
      }
    }
    assert.deepEqual([...new Set(stray)], [], `${service}: rows the registry does not own`);
    assert.ok(owned > 0, `${service}: no service-owned row landed`);
    // Every service row is attributed to this account.
    for (const t of Object.keys(reg.SERVICE_TABLES)) {
      const rows = db.prepare(reg.partitionRule(t).svcSql).all().filter((r) => r.svc === service);
      for (const r of rows) assert.equal(r.account_id, accountId, `${t} row ${r.row_id}`);
    }
    results[service] = { tables: [...changed.keys()].sort(), gaps: [...gaps] };
  });
}

test('census: each open gap is still written by a capture (resolve it, then drop the entry)', () => {
  const seen = new Set(Object.values(results).flatMap((r) => r.gaps));
  for (const t of Object.keys(OPEN_GAPS)) assert.ok(seen.has(t), `${t} is listed as a gap but no capture wrote it`);
  // eslint-disable-next-line no-console
  for (const [s, r] of Object.entries(results)) console.log(`# ${s}: ${r.tables.join(', ')}`);
});

test('flag off: the owner whole-artist edition carries every service row (format 1, unchanged)', () => {
  const file = freshDbFile();
  const accountId = 'acc-census-owner';
  let name = null;
  for (const service of SERVICES) {
    const payload = payloadFor(service);
    if (!name) { name = artistName(payload); upsertAccount({ id: accountId, name }); }
    // The replay corpus names two scrubbed artists; let each capture attribute.
    getDb().prepare('UPDATE accounts SET name = ? WHERE id = ?').run(artistName(payload), accountId);
    const pv = buildSyncPreview(accountId, payload);
    assert.ok(!pv.error && pv.token, `${service}: ${pv.error}`);
    assert.equal(commitSyncImport(accountId, pv.token).ok, true, service);
  }
  const db = getDb();
  const expected = {};
  const svcSeen = new Set();
  for (const t of reg.TRAVEL_ARTIST) {
    const rows = db.prepare(reg.partitionRule(t).svcSql).all().filter((r) => r.account_id === accountId);
    if (rows.length) expected[t] = rows.length;
    for (const r of rows) if (r.svc) svcSeen.add(r.svc);
  }
  assert.deepEqual([...svcSeen].sort(), [...SERVICES].sort(), 'the fixture holds rows of all four services');
  closeDatabase();
  const out = path.join(TEST_BASE, 'owner-out');
  // Pinned to format 1: this test is the flag-off (pre-cutover) contract; with
  // SA_SERVICE_EDITIONS=1 the default base is format 2, which leaves service rows out.
  const ed = build.buildEdition({ sourceDbPath: file, partition: build.artistPartition(accountId), outDir: out, force: true, now: '2026-10-19T00:00:00.000Z', format: 1 });
  assert.equal(ed.manifest.format, 1);
  const got = {};
  for (const [t, info] of Object.entries(ed.manifest.tables)) if (info.rows) got[t] = info.rows;
  assert.deepEqual(got, expected, 'every travelling row of the artist, service rows included');
});

test('live keys (opt-in): every streaming platform key in a live-DB copy is a service key', { skip: !process.env.SA_LIVE_DB_COPY && 'SA_LIVE_DB_COPY not set' }, () => {
  const db = new DatabaseSync(process.env.SA_LIVE_DB_COPY, { readOnly: true });
  try {
    const known = new Set(Object.values(reg.SERVICE_PLATFORM_KEYS).flat());
    const streamingBases = new Set(['spotify', 'applemusic', 'amazon', 'pandora']);
    const missing = [];
    for (const [t, col] of Object.entries(reg.SERVICE_TABLES)) {
      let keys;
      try { keys = db.prepare(`SELECT DISTINCT ${col} AS k FROM ${t}`).all().map((r) => r.k); } catch (_) { continue; }
      for (const k of keys) {
        if (typeof k !== 'string' || known.has(k)) continue;
        const base = foldStreamingPlatform(k).replace(/_\d+$/, '');
        if (streamingBases.has(base)) missing.push(`${t}.${col}=${k}`);
      }
    }
    assert.deepEqual(missing, []);
  } finally { db.close(); }
});
