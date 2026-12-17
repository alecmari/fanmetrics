'use strict';

// CREATIVE EDGE-CASE — category 2: malformed / partial sync payloads.
//
// The ingest path must REJECT or DEGRADE on bad input — never throw out of
// buildSyncPreview/commitSyncImport, and never fabricate a 0 where the source
// gave us garbage. Probes:
//   - null / non-object payload, missing platform, missing capturedAt → {error}
//   - sources: null, {}, empty streamSources, source rows missing `source` → 0 rows
//   - unknown platform_key → DEGRADE (stored + readable), never a throw
//   - NaN / non-numeric percentage → stored as NULL ("unknown"), NEVER 0
//   - negative / >100 percentage → stored VERBATIM (honest pass-through, not
//     silently clamped to a fabricated 0/100)
//   - garbage demographic bucket value → NULL pct, never 0
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'creative-malformed-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import/index');
const { loadSources } = require('../electron/v2/read-models/sources-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// Helper: build a preview + commit, return both. Never let the call itself throw.
function importPayload(accountId, payload) {
  const preview = buildSyncPreview(accountId, payload);
  if (!preview || !preview.ok || !preview.token) return { preview, result: null };
  return { preview, result: commitSyncImport(accountId, preview.token) };
}

function sourceRowsFor(accountId, platformKey) {
  return getDb().prepare(
    'SELECT source, percentage FROM audience_sources WHERE account_id=? AND platform_key=? ORDER BY source'
  ).all(accountId, platformKey);
}

test('malformed: null / non-object / missing-field payloads are rejected, never thrown', () => {
  freshDb();
  upsertAccount({ id: 'acc-m1', name: 'Artist' });

  assert.doesNotThrow(() => buildSyncPreview('acc-m1', null), 'null payload does not throw');
  assert.ok(buildSyncPreview('acc-m1', null).error, 'null payload → {error}');
  assert.ok(buildSyncPreview('acc-m1', 'not-an-object').error, 'string payload → {error}');
  assert.ok(buildSyncPreview('acc-m1', { capturedAt: '2026-06-08' }).error, 'missing platform → {error}');
  assert.ok(buildSyncPreview('acc-m1', { platform: 'spotify' }).error, 'missing capturedAt → {error}');
  assert.ok(buildSyncPreview('', { platform: 'spotify', capturedAt: '2026-06-08' }).error, 'missing accountId → {error}');

  // A rejected preview yields no token → commit is a clean no-op, never a throw.
  const rejected = buildSyncPreview('acc-m1', null);
  assert.doesNotThrow(() => commitSyncImport('acc-m1', rejected.token), 'commit of a rejected payload does not throw');
});

test('malformed: null / empty / source-less sources degrade to zero rows (no throw)', () => {
  // A minimal release makes the payload non-empty so the empty-harvest guard passes.
  // The test is specifically about source-row degradation, not about empty payloads.
  const withRelease = (extra) => ({
    platform: 'spotify',
    releases: [{ title: 'Demo', allTimeStreams: 1000 }],
    ...extra,
  });

  freshDb();
  upsertAccount({ id: 'acc-m2', name: 'Artist' });

  // sources: null — the non-empty releases field satisfies the harvest guard.
  let r = importPayload('acc-m2', withRelease({ capturedAt: '2026-06-01', sources: null }));
  assert.ok(r.result && r.result.ok, 'null sources commits ok');
  assert.equal(sourceRowsFor('acc-m2', 'spotify').length, 0, 'null sources → 0 source rows');

  // sources: {} and empty streamSources
  freshDb();
  upsertAccount({ id: 'acc-m2', name: 'Artist' });
  r = importPayload('acc-m2', withRelease({ capturedAt: '2026-06-02', sources: { streamSources: [] } }));
  assert.ok(r.result && r.result.ok, 'empty streamSources commits ok');
  assert.equal(sourceRowsFor('acc-m2', 'spotify').length, 0, 'empty streamSources → 0 source rows');

  // streamSources rows that omit both `source` and `name` are skipped (one key is required).
  freshDb();
  upsertAccount({ id: 'acc-m2', name: 'Artist' });
  r = importPayload('acc-m2', withRelease({
    capturedAt: '2026-06-03',
    sources: { streamSources: [{ percentage: 50 }, { source: '', percentage: 50 }, { source: 'Library', percentage: 44 }] },
  }));
  assert.ok(r.result && r.result.ok, 'source-less rows commit ok');
  const rows = sourceRowsFor('acc-m2', 'spotify');
  assert.equal(rows.length, 1, 'only the row with a real `source` is stored');
  assert.equal(rows[0].source, 'Library', 'the named source survived');
});

test('malformed: an unknown platform_key DEGRADES (stored + readable), never throws', () => {
  freshDb();
  upsertAccount({ id: 'acc-m3', name: 'Artist' });

  let vm;
  assert.doesNotThrow(() => {
    importPayload('acc-m3', {
      platform: 'myspace', capturedAt: '2026-06-08',
      sources: { streamSources: [{ source: 'Library', percentage: 60 }, { source: 'Browse', percentage: 40 }] },
    });
    vm = loadSources('acc-m3');
  }, 'unknown platform does not throw through ingest or read');

  assert.equal(vm.platforms.length, 1, 'the unknown platform is still surfaced');
  assert.equal(vm.platforms[0].platformKey, 'myspace', 'platformKey preserved verbatim');
  assert.equal(vm.platforms[0].segments.length, 2, 'its segments are readable');
});

test('malformed: NaN / non-numeric percentage stores NULL, never a fabricated 0', () => {
  freshDb();
  upsertAccount({ id: 'acc-m4', name: 'Artist' });

  let result;
  assert.doesNotThrow(() => {
    const p = buildSyncPreview('acc-m4', {
      platform: 'amazon', capturedAt: '2026-06-08',
      sources: { streamSources: [{ source: 'Library', percentage: 'not-a-number' }, { source: 'Browse', percentage: 41 }] },
    });
    result = commitSyncImport('acc-m4', p.token);
  }, 'a non-numeric percentage never throws out of commit');
  assert.ok(result && result.ok, 'commit reports ok (degrade, not crash)');

  const lib = getDb().prepare(
    "SELECT percentage FROM audience_sources WHERE account_id=? AND source='Library'"
  ).get('acc-m4');
  assert.ok(lib, 'the row is still recorded');
  assert.notEqual(lib.percentage, 0, 'garbage percentage is NOT fabricated as 0');
  assert.equal(lib.percentage, null, 'garbage percentage is stored as NULL ("unknown")');

  // The valid sibling row is unaffected.
  const browse = getDb().prepare(
    "SELECT percentage FROM audience_sources WHERE account_id=? AND source='Browse'"
  ).get('acc-m4');
  assert.equal(browse.percentage, 41, 'a valid percentage alongside garbage is preserved');
});

test('malformed: negative / >100 percentages pass through verbatim (no fabricated clamp)', () => {
  freshDb();
  upsertAccount({ id: 'acc-m5', name: 'Artist' });

  importPayload('acc-m5', {
    platform: 'amazon', capturedAt: '2026-06-08',
    sources: { streamSources: [{ source: 'Library', percentage: -5 }, { source: 'Browse', percentage: 150 }] },
  });

  const rows = sourceRowsFor('acc-m5', 'amazon');
  const lib = rows.find((r) => r.source === 'Library');
  const browse = rows.find((r) => r.source === 'Browse');
  assert.equal(lib.percentage, -5, 'a negative percentage is stored verbatim, not zeroed');
  assert.equal(browse.percentage, 150, 'an over-100 percentage is stored verbatim, not clamped');
});

test('malformed: garbage demographic bucket value stores NULL pct, never 0', () => {
  freshDb();
  upsertAccount({ id: 'acc-m6', name: 'Artist' });

  let result;
  assert.doesNotThrow(() => {
    const p = buildSyncPreview('acc-m6', {
      platform: 'spotify', capturedAt: '2026-06-08',
      demographics: { gender: { male: 'oops', female: 60 } },
    });
    result = commitSyncImport('acc-m6', p.token);
  }, 'garbage demographic value never throws');
  assert.ok(result && result.ok, 'commit ok');

  const male = getDb().prepare(
    "SELECT pct FROM audience_demographics WHERE account_id=? AND bucket='male'"
  ).get('acc-m6');
  assert.ok(male, 'the bucket row is recorded');
  assert.notEqual(male.pct, 0, 'garbage pct is NOT fabricated as 0');
  assert.equal(male.pct, null, 'garbage pct is stored as NULL');
  const female = getDb().prepare(
    "SELECT pct FROM audience_demographics WHERE account_id=? AND bucket='female'"
  ).get('acc-m6');
  assert.equal(female.pct, 60, 'a valid sibling bucket is preserved');
});
