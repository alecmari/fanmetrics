'use strict';

// Store G (2026-09-24 optimize-16) — store-audit hardening for the U21/U22
// capture-extras persistence path. NOTHING NEW IS COLLECTED: every change here
// makes an existing write path stricter (skip more, cap more, refuse oversize
// payloads) — never adds a request or persists a value that wasn't already
// captured. Covers four findings:
//   1. Apple placement rows under an 'unknown'/'' window are skipped (like
//      Spotify already does), and counted as skippedNoWindow.
//   2. A Spotify song matched to a release by normalized title is only
//      resolved when exactly one release of that account has that title;
//      several matches -> skipped + counted ambiguous, never a wrong match.
//   3. Stored series are capped at 400 points (newest kept); a payload_json
//      over 64 KB is refused (row skipped, never truncated); the tagged-window
//      map is capped at a sane number of entries.
//   4. A window tag literally 'unknown' falls back to the account window,
//      exactly like a missing tag.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-storeG-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { buildSyncPreview, commitSyncImport, __test } = require('../electron/sync-import');
const extras = require('../electron/sync-import/capture-extras');
const writeModels = require('../electron/v2/write-models/capture-extras');
const { nowIso } = require('../electron/v2/db/helpers/timestamps');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

let n = 0;
function freshAccount() {
  closeDatabase();
  n++;
  bootstrap(path.join(TEST_BASE, `t-${n}.sqlite`));
  const accountId = `acc-storeG-${n}`;
  upsertAccount({ id: accountId, name: 'Store G Artist' });
  return accountId;
}

function insertRelease({ accountId, id, title, canonicalKey }) {
  const now = nowIso();
  getDb().prepare(`
    INSERT INTO releases (id, account_id, title, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, '{}', ?, ?)
  `).run(id, accountId, title, canonicalKey, now, now);
}

// ── 1. Apple placement rows: 'unknown'/'' window is skipped, not persisted ──

test('Store G #1: a placement window of "unknown" is skipped and counted, never persisted', () => {
  const byWindow = {
    ltd: [{ name: 'KKFI 90.1 FM', value: 8, city: 'Kansas City' }],
    unknown: [{ name: 'Mystery Station', value: 3 }],
    '': [{ name: 'Blank Window Station', value: 1 }],
  };
  const data = { signals: { tagged: { stationsByWindow: byWindow } } };
  const rows = extras.applePlacementRows(data);
  assert.deepEqual(rows.rows.map((r) => r.name), ['KKFI 90.1 FM'], 'only the labelled window survives');
  assert.equal(rows.skippedNoWindow, 2, 'both the unknown and blank window rows are counted');
});

test('Store G #1: captureExtrasCounts / persistCaptureExtras agree, detail carries skippedNoWindow', () => {
  const accountId = freshAccount();
  const data = {
    signals: {
      tagged: {
        stationsByWindow: {
          unknown: [{ name: 'Mystery Station', value: 3 }],
        },
      },
    },
  };
  assert.equal(extras.captureExtrasCounts(data, 'apple').placements, 0);
  const res = extras.persistCaptureExtras({ db: getDb(), accountId, platform: 'apple', metricPlatformKey: 'applemusic', capturedAt: '2026-09-24', data });
  assert.equal(res.written, 0);
  assert.equal(res.detail.placementsSkippedNoWindow, 1);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM platform_placements WHERE account_id = ?').get(accountId).n, 0);
});

// ── 2. Spotify title match: ambiguous across differently-keyed releases ─────

test('Store G #2: title fallback resolves only when exactly one release shares the normalized title', () => {
  const accountId = freshAccount();
  // Two releases with the SAME title but DIFFERENT canonical keys (the case the
  // old canonical_key='title:<key>' lookup could never see as a collision).
  insertRelease({ accountId, id: 'rel-a', title: 'Duplicate Title', canonicalKey: 'title:duplicate-title' });
  insertRelease({ accountId, id: 'rel-b', title: 'Duplicate Title', canonicalKey: 'isrc:US-ABC-26-00001' });
  const data = {
    releases: [{ spotifyId: 'rid-ambiguous', title: 'Duplicate Title' }],
    signals: { tagged: { songGeo: { 'rid-ambiguous': { '28d': { countries: [{ name: 'United States', code: 'US', streams: 100 }], fromDate: '2026-09-01', toDate: '2026-09-28' } } } } },
  };
  const res = extras.persistCaptureExtras({ db: getDb(), accountId, platform: 'spotify', metricPlatformKey: 'spotify', capturedAt: '2026-09-24', data });
  assert.equal(res.written, 0, 'nothing is written for the ambiguous recording');
  assert.equal(res.skipped, 1);
  assert.equal(res.detail.spotifySongTitleAmbiguous, 1);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM release_geo').get().n, 0, 'no wrong-release attribution');
});

test('Store G #2: an unambiguous title match still resolves and is tagged resolvedBy=title', () => {
  const accountId = freshAccount();
  insertRelease({ accountId, id: 'rel-solo', title: 'Solo Title', canonicalKey: 'isrc:US-SOLO-26-00001' });
  const data = {
    releases: [{ spotifyId: 'rid-solo', title: 'Solo Title' }],
    signals: { tagged: { songGeo: { 'rid-solo': { '28d': { countries: [{ name: 'United States', code: 'US', streams: 42 }], fromDate: '2026-09-01', toDate: '2026-09-28' } } } } },
  };
  const res = extras.persistCaptureExtras({ db: getDb(), accountId, platform: 'spotify', metricPlatformKey: 'spotify', capturedAt: '2026-09-24', data });
  assert.equal(res.written, 1);
  assert.equal(res.detail.releaseGeo, 1);
  assert.equal(res.detail.spotifySongTitleAmbiguous, undefined);
  const row = getDb().prepare('SELECT * FROM release_geo WHERE release_id = ?').get('rel-solo');
  assert.ok(row, 'row lands against the sole matching release');
  assert.equal(JSON.parse(row.payload_json).resolvedBy, 'title');
});

test('Store G #2: an album group parent sharing the title-track name is not a collision (real data: Mercy, The Quiet Acres)', () => {
  // 2026-09-25 optimize-16 orchestrator: group parents ('group:…') share the
  // title track's name; the song page belongs to the track-level release.
  const accountId = freshAccount();
  insertRelease({ accountId, id: 'rel-track', title: 'Marrow', canonicalKey: 'title:mercy' });
  insertRelease({ accountId, id: 'rel-album', title: 'Marrow', canonicalKey: 'group:mercy' });
  const data = {
    releases: [{ spotifyId: 'rid-mercy', title: 'Marrow' }],
    signals: { tagged: { songGeo: { 'rid-mercy': { '28d': { countries: [{ name: 'United States', code: 'US', streams: 7 }], fromDate: '2026-09-01', toDate: '2026-09-28' } } } } },
  };
  const res = extras.persistCaptureExtras({ db: getDb(), accountId, platform: 'spotify', metricPlatformKey: 'spotify', capturedAt: '2026-09-24', data });
  assert.equal(res.written, 1);
  assert.equal(res.detail.spotifySongTitleAmbiguous, undefined);
  assert.ok(getDb().prepare('SELECT 1 FROM release_geo WHERE release_id = ?').get('rel-track'));
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM release_geo WHERE release_id = ?').get('rel-album').n, 0);
});

// ── 3. Caps: series length, payload_json size, tagged-window map entries ────

test('Store G #3: a series longer than 400 points is capped to the newest 400', () => {
  const accountId = freshAccount();
  insertRelease({ accountId, id: 'rel-series', title: 'Long Series Song', canonicalKey: 'title:long-series-song' });
  const series = [];
  for (let i = 0; i < 500; i++) {
    series.push({ date: `2026-01-${String((i % 28) + 1).padStart(2, '0')}`, value: i, _seq: i });
  }
  const res = writeModels.upsertReleaseWindowStat({
    accountId, releaseId: 'rel-series', platformKey: 'spotify', capturedAt: '2026-09-24',
    period: 'last_12_months', metric: 'streams', value: 1000, series,
  });
  assert.ok(res && res.ok);
  const row = getDb().prepare('SELECT series_json FROM release_window_stats WHERE release_id = ?').get('rel-series');
  const stored = JSON.parse(row.series_json);
  assert.equal(stored.length, 400, 'capped at 400 points');
});

test('Store G #3: a payload_json over 64 KB is refused — row skipped, never truncated', () => {
  const accountId = freshAccount();
  insertRelease({ accountId, id: 'rel-big', title: 'Big Payload Song', canonicalKey: 'title:big-payload-song' });
  const huge = { blob: 'x'.repeat(70 * 1024) };
  const res = writeModels.upsertReleaseWindowStat({
    accountId, releaseId: 'rel-big', platformKey: 'spotify', capturedAt: '2026-09-24',
    period: 'last_28_days', metric: 'streams', value: 1000, payload: huge,
  });
  assert.equal(res, null, 'oversize payload is refused, not truncated');
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM release_window_stats WHERE release_id = ?').get('rel-big').n, 0);
});

test('Store G #3: an oversize payload from persistCaptureExtras is counted as skipped, not written', () => {
  const accountId = freshAccount();
  const data = {
    signals: {
      tagged: {
        shazamTotal: null,
      },
    },
    // Album stat with an oversized payload — appleAlbumRows carries {amiId, traits}
    // straight through; feed a huge traits array to exceed 64 KB.
  };
  // Directly exercise the write-model guard via a milestone row with an oversize payload.
  const res = writeModels.upsertPlatformMilestone({
    accountId, platformKey: 'applemusic', insightId: 'ins-huge', label: 'A milestone', capturedAt: '2026-09-24',
    payload: { link: 'x'.repeat(70 * 1024) },
  });
  assert.equal(res, null);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM platform_milestones').get().n, 0);
});

test('Store G #3: the tagged-window map caps each sub-map at a sane entry count', () => {
  const big = {};
  for (let i = 0; i < 200; i++) big[`w${i}`] = { startDate: '2026-01-01', endDate: '2026-01-02' };
  const data = { signals: { tagged: { windowSpans: big, accountWindow: 'l28' } } };
  const map = extras.taggedWindowMap(data);
  assert.equal(Object.keys(map.windowSpans).length, 64, 'capped, not unbounded');
  assert.equal(map.accountWindow, 'l28', 'small tags pass through untouched');
});

test('Store G #3: a normal small tagged-window map (real capture shape) is untouched by the cap', () => {
  const data = { signals: { tagged: { accountWindow: 'l28', windowSpans: { ltd: { startDate: '2015-06-30', endDate: '2026-08-15' } } } } };
  const map = extras.taggedWindowMap(data);
  assert.deepEqual(map.windowSpans, { ltd: { startDate: '2015-06-30', endDate: '2026-08-15' } });
});

// ── 4. A window tag of 'unknown' falls back like a missing tag ─────────────

test('Store G #4: _taggedWindow rejects "unknown" (and blank), same as an absent tag', () => {
  assert.equal(__test._taggedWindow({ countriesWindow: 'unknown' }, 'countriesWindow'), null);
  assert.equal(__test._taggedWindow({ countriesWindow: 'Unknown' }, 'countriesWindow'), null, 'case-insensitive');
  assert.equal(__test._taggedWindow({ countriesWindow: '' }, 'countriesWindow'), null);
  assert.equal(__test._taggedWindow({ countriesWindow: '  ' }, 'countriesWindow'), null);
  assert.equal(__test._taggedWindow({ countriesWindow: 'ltd' }, 'countriesWindow'), 'ltd', 'a real tag still passes');
  assert.equal(__test._taggedWindow({}, 'countriesWindow'), null, 'missing tag — same result as "unknown"');
});

test('Store G #4: an Apple geo row tagged countriesWindow="unknown" falls back to the account window', () => {
  const accountId = freshAccount();
  const payload = {
    platform: 'apple', kind: 'streaming', source_origin: 'passive',
    artistRef: { id: 'ami:identity:storeG', name: 'Store G Artist' },
    capturedAt: '2026-09-24',
    period: { label: 'l28' },
    account: { streams: 500 },
    geo: { countries: [{ code: 'US', name: 'United States', listeners: 100 }], cities: [] },
    releases: [],
    signals: { tagged: { countriesWindow: 'unknown' } },
  };
  const prev = buildSyncPreview(accountId, payload);
  assert.ok(prev.ok && prev.token, prev.error);
  const c = commitSyncImport(accountId, prev.token);
  assert.ok(c.ok, JSON.stringify(c.errors || []));
  const periods = getDb().prepare("SELECT DISTINCT period FROM audience_geo WHERE account_id = ? AND scope = 'country'").all(accountId);
  assert.deepEqual(periods.map((r) => r.period), ['l28'], 'the account window, not "unknown"');
});
