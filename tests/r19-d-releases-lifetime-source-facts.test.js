'use strict';

// 1.9 Plan D, Releases R1b (commit A, controller ruling): the discography read
// model's per-service lifetime rows (`lifetimeByPlatform`) keep the source
// facts the service's reading carries, so the Releases screen can draw a
// source card beside a per-service figure. Before this, `_lifetimeByPlatform`
// built each row field by field and dropped `sourceFacts`.
//
// A service with no facts says `null`, never an empty object standing in for
// facts. Runs on a temp SQLite built here (no clone fixture), so it never skips.

const test = require('node:test');
const { mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { installElectronStub, makeTempBase } = require('./helpers/concurrency');
const BASE = makeTempBase('r19-d-releases-lifetime-source-facts');
installElectronStub(BASE);
test.after(() => { try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

const NOW = '2026-11-13T15:00:00.000Z';
mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) });

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount, upsertPlatform } = require('../electron/v2/write-models/accounts');
const { upsertRelease } = require('../electron/v2/write-models/releases');
const WS = require('../electron/v2/read-models/presentation/weekly-streams');
const { loadDiscography } = require('../electron/v2/read-models/discography-read-model');

const ACC = 'acc-lsf';
const REL = 'rel-lsf-a';

function build() {
  closeDatabase();
  bootstrap(path.join(BASE, 'fixture.db'));
  const db = getDb();
  upsertAccount({ id: ACC, name: 'Lifetime Facts' });
  for (const pk of ['spotify', 'applemusic', 'youtubemusic']) upsertPlatform({ accountId: ACC, platformKey: pk, username: `lsf_${pk}` });
  db.prepare("INSERT INTO sync_local_identity (id, peer_id, org_id, device_label, paired_at) VALUES ('self', 'peer-a', 'org-1', 'MacBook', ?)").run(NOW);
  db.prepare("INSERT INTO sync_peers (peer_id, org_id, device_label, first_seen_at) VALUES ('peer-b', 'org-1', 'Mac mini', ?)").run(NOW);
  upsertRelease({ id: REL, accountId: ACC, title: 'Paper Moons', canonicalKey: 'title:paper moons', releaseDate: '2026-09-01' });
  const rmp = (pk, at, streams, source, payload) => db.prepare(
    'INSERT INTO release_metric_points (release_id, account_id, platform_key, captured_at, streams, source, payload_json) VALUES (?,?,?,?,?,?,?)',
  ).run(REL, ACC, pk, at, streams, source, JSON.stringify(payload));
  rmp('spotify', '2026-11-03', 1400, 'passive', { streamsBasis: 'lifetime', dataThrough: '2026-11-03', dataThroughBasis: 'reported', readAt: '2026-11-04T08:00:00.000Z', readBy: 'peer-a' });
  rmp('spotify', '2026-11-10', 1500, 'passive', { streamsBasis: 'lifetime', dataThrough: '2026-11-10', dataThroughBasis: 'reported', readAt: '2026-11-11T08:00:00.000Z', readBy: 'peer-b' });
  rmp('applemusic', '2026-11-04', 900, 'passive', { streamsBasis: 'lifetime' });
  rmp('applemusic', '2026-11-11', 950, 'passive', { streamsBasis: 'lifetime' });
  rmp('youtubemusic', '2026-11-03', 3800, 'api', { source: 'scraped' });
  rmp('youtubemusic', '2026-11-12', 3900, 'api', { source: 'scraped' });
}

build();

const { foldStreamingPlatform: fold } = require('../electron/v2/read-models/presentation/platform-registry');

test('each per-service lifetime row carries the same source facts as its platform total', () => {
  const rel = loadDiscography(ACC).releases.find((r) => r.id === REL);
  assert.ok(rel, 'the release is in the answer');
  assert.ok(Array.isArray(rel.lifetimeByPlatform) && rel.lifetimeByPlatform.length === 3, 'three services');
  for (const row of rel.lifetimeByPlatform) {
    const total = rel.platformTotals.find((t) => fold(t.platformKey) === row.platform);
    assert.ok(total && total.sourceFacts, `${row.platform}: its platform total has facts`);
    assert.ok(Object.prototype.hasOwnProperty.call(row, 'sourceFacts'), `${row.platform}: the row has a sourceFacts field`);
    assert.deepEqual(row.sourceFacts, total.sourceFacts, `${row.platform}: same facts as its platform total`);
  }
  const spotify = rel.lifetimeByPlatform.find((r) => r.platform === 'spotify');
  assert.deepEqual(spotify.sourceFacts.capturedBy, { peerId: 'peer-b', label: 'Mac mini' });
  assert.equal(spotify.sourceFacts.dataThrough, '2026-11-10');
  const ytm = rel.lifetimeByPlatform.find((r) => r.platform === 'youtubemusic');
  assert.equal(ytm.sourceFacts.precision, 'rounded');
});

test('the catalog per-service rows carry facts too (the newest reading behind each)', () => {
  const vm = loadDiscography(ACC);
  const catalog = vm.summary.find((c) => c.key === 'catalog');
  const list = catalog.lifetimeByPlatform;
  assert.equal(list.length, 3, 'three services on the catalog');
  for (const row of list) {
    assert.ok(row.sourceFacts && typeof row.sourceFacts === 'object', `${row.platform}: catalog row has facts`);
  }
});

test('a service with no facts says null, never an empty object', () => {
  const real = WS.weeklyStreamsChange;
  const m = mock.method(WS, 'weeklyStreamsChange', (...args) => {
    const out = real(...args);
    return { ...out, perPlatform: out.perPlatform.map((p) => (p.platform === 'applemusic' ? { ...p, sourceFacts: undefined } : p)) };
  });
  try {
    const rel = loadDiscography(ACC).releases.find((r) => r.id === REL);
    const apple = rel.lifetimeByPlatform.find((r) => r.platform === 'applemusic');
    assert.ok(apple, 'Apple Music row present');
    assert.strictEqual(apple.sourceFacts, null);
    const spotify = rel.lifetimeByPlatform.find((r) => r.platform === 'spotify');
    assert.ok(spotify.sourceFacts && Object.keys(spotify.sourceFacts).length === 7, 'the others keep their seven facts');
  } finally {
    m.mock.restore();
  }
});
