'use strict';

// Title-alias resolution in upsertRelease: a release whose payload_json
// .titleAliases contains an incoming NORMALIZED title absorbs the upsert
// instead of spawning a duplicate row. Motivating case: YouTube Music lists
// "Quill Of The 44's" (no suffix) for the same recording Spotify lists as
// "Quill Of The 44's - Live" — without an alias the scraper ingest creates a
// duplicate top-level release.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'release-alias-'));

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
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertRelease, upsertReleaseMetricPoint } = require('../electron/v2/write-models/releases');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `alias-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = new Date().toISOString();
const ACC = 'aaaa0000-0000-0000-0000-000000000001';

function seedAccount() {
  getDb().prepare(`
    INSERT INTO accounts (id, name, created_at, updated_at)
    VALUES (?, 'Alias Artist', ?, ?)
  `).run(ACC, NOW, NOW);
}

test('alias title upserts onto the existing release (no duplicate row)', () => {
  freshDb();
  seedAccount();

  const live = upsertRelease({
    accountId: ACC,
    title: "Quill Of The 44's - Live",
    releaseDate: '2009-07-21',
    payload: { artworkUrl: 'data:image/png;base64,x', titleAliases: ['quill of the 44 s'] },
  });
  assert.ok(live && live.ok);

  // The YT-variant title (normalizes to the alias) lands on the SAME release.
  const yt = upsertRelease({
    accountId: ACC,
    title: "Quill Of The 44's",
    payload: { source: 'scraped', service: 'youtubemusic' },
  });
  assert.equal(yt.id, live.id, 'alias resolved to the existing release');
  assert.equal(yt.canonicalKey, live.canonicalKey, 'canonical key stays the stored one');

  const rows = getDb().prepare('SELECT title, canonical_key, payload_json FROM releases WHERE account_id = ?').all(ACC);
  assert.equal(rows.length, 1, 'no duplicate release row');
  assert.equal(rows[0].title, "Quill Of The 44's - Live", 'display title stays canonical');
  const payload = JSON.parse(rows[0].payload_json);
  assert.equal(payload.artworkUrl, 'data:image/png;base64,x', 'merge keeps existing payload keys');
  assert.deepEqual(payload.titleAliases, ['quill of the 44 s'], 'aliases survive the merge');
  assert.equal(payload.service, 'youtubemusic', 'incoming payload keys merged in');

  // Metric points written against the alias upsert id land on the one release.
  upsertReleaseMetricPoint({
    releaseId: yt.id, platformKey: 'youtubemusic', capturedAt: '2026-06-12', streams: 65000,
  });
  const pts = getDb().prepare('SELECT release_id, streams FROM release_metric_points').all();
  assert.equal(pts.length, 1);
  assert.equal(pts[0].release_id, live.id);
});

test('non-alias titles still create their own releases', () => {
  freshDb();
  seedAccount();
  upsertRelease({
    accountId: ACC, title: 'Anchor Song', payload: { titleAliases: ['anchor song live'] },
  });
  const other = upsertRelease({ accountId: ACC, title: 'Different Song', payload: {} });
  assert.ok(other && other.ok);
  const n = getDb().prepare('SELECT COUNT(*) AS n FROM releases WHERE account_id = ?').get(ACC).n;
  assert.equal(n, 2, 'unrelated title is a new release');
});

test('UPC/ISRC-keyed upserts never consult aliases', () => {
  freshDb();
  seedAccount();
  upsertRelease({
    accountId: ACC, title: 'Keyed Song', payload: { titleAliases: ['upc twin'] },
  });
  const upc = upsertRelease({ accountId: ACC, title: 'UPC Twin', upc: '123456789012', payload: {} });
  assert.ok(upc && upc.ok);
  assert.equal(upc.canonicalKey, 'upc:123456789012');
  const n = getDb().prepare('SELECT COUNT(*) AS n FROM releases WHERE account_id = ?').get(ACC).n;
  assert.equal(n, 2, 'UPC identity wins over a title alias');
});

test('alias hit is account-scoped', () => {
  freshDb();
  seedAccount();
  const ACC2 = 'aaaa0000-0000-0000-0000-000000000002';
  getDb().prepare(`
    INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, 'Other Artist', ?, ?)
  `).run(ACC2, NOW, NOW);

  upsertRelease({ accountId: ACC, title: 'Shared Name - Live', payload: { titleAliases: ['shared name'] } });
  const other = upsertRelease({ accountId: ACC2, title: 'Shared Name', payload: {} });
  const n2 = getDb().prepare('SELECT COUNT(*) AS n FROM releases WHERE account_id = ?').get(ACC2).n;
  assert.equal(n2, 1, 'other account gets its own release');
  assert.notEqual(
    other.id,
    getDb().prepare('SELECT id FROM releases WHERE account_id = ?').get(ACC).id
  );
});
