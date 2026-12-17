'use strict';

// fix16 wiring w-capture, item 4 (xss-a-r2-1): artworkUrl is validated at WRITE
// time. Only an https: URL with no quote/paren/backslash/whitespace, or the
// app's own sa-cover://<sha1>, may be stored as a release cover, whichever
// source tries (capture harvest, lookup, an applied suggestion). The capture
// extras row builder drops anything else before the cover chain sees it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'fix16-wire-artwork-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertRelease } = require('../electron/v2/write-models/releases');
const autoCover = require('../electron/covers/auto-cover');
const extras = require('../electron/sync-import/capture-extras');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

let n = 0;
function fresh() {
  closeDatabase();
  n++;
  bootstrap(path.join(TEST_BASE, `a-${n}.sqlite`));
  const db = getDb();
  upsertAccount({ id: 'acct-1', name: 'Delia Marsh' });
  const { id } = upsertRelease({ accountId: 'acct-1', title: 'September', releaseType: 'single', releaseDate: '2020-01-01', payload: {} });
  return { db, releaseId: id };
}
const payloadOf = (db, id) => JSON.parse(db.prepare('SELECT payload_json FROM releases WHERE id = ?').get(id).payload_json || '{}');

const SA = `sa-cover://${'a'.repeat(40)}`;
const HOSTILE = [
  "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
  "data:image/png;base64,AAAA",
  "javascript:alert(1)",
  'http://is1-ssl.mzstatic.com/a.jpg',
  "https://x.test/a.jpg') ; background:url('data:x",
  'https://x.test/a b.jpg',
  'https://x.test/a\\b.jpg',
  'https://x.test/"a.jpg',
  'https://x.test/<a>.jpg',
  'https://user:pw@x.test/a.jpg',
  'https://x.test/a.jpg\n',
  'sa-cover://not-a-key',
  `sa-cover://${'a'.repeat(40)}/../x`,
  '//x.test/a.jpg',
  `https://x.test/${'a'.repeat(3000)}`,
  '',
  null,
  42,
];

test('isSafeArtworkUrl: https and sa-cover pass; data:, http:, breakouts and junk fail', () => {
  assert.equal(autoCover.isSafeArtworkUrl('https://is1-ssl.mzstatic.com/image/thumb/x/600x600bb.jpg'), true);
  assert.equal(autoCover.isSafeArtworkUrl('https://is1-ssl.mzstatic.com/image/thumb/x/{w}x{h}bb.jpg'), true);
  assert.equal(autoCover.isSafeArtworkUrl(SA), true);
  for (const v of HOSTILE) assert.equal(autoCover.isSafeArtworkUrl(v), false, `must refuse ${JSON.stringify(v)}`);
});

test('applyCover / applyCaptureArtwork store nothing for a hostile url, from any source', () => {
  const { db, releaseId } = fresh();
  for (const source of ['capture', 'lookup', 'manual']) {
    const res = autoCover.applyCover({ accountId: 'acct-1', releaseId, artworkUrl: HOSTILE[0], source, db });
    assert.deepEqual(res, { ok: true, applied: false, reason: 'unsafe artwork url' });
  }
  const cap = autoCover.applyCaptureArtwork({ accountId: 'acct-1', releaseId, artworkUrl: HOSTILE[4], db });
  assert.equal(cap.applied, false);
  assert.equal(payloadOf(db, releaseId).artworkUrl, undefined, 'nothing stored');

  // A safe capture still lands, and a hostile one never replaces it.
  assert.equal(autoCover.applyCaptureArtwork({ accountId: 'acct-1', releaseId, artworkUrl: 'https://cdn.test/c.jpg', db }).applied, true);
  autoCover.applyCaptureArtwork({ accountId: 'acct-1', releaseId, artworkUrl: HOSTILE[0], db });
  assert.equal(payloadOf(db, releaseId).artworkUrl, 'https://cdn.test/c.jpg');
  assert.equal(autoCover.applyCover({ accountId: 'acct-1', releaseId, artworkUrl: SA, source: 'manual', db }).applied, true);
});

test('applySuggestedCover refuses a stored suggestion whose url is unsafe', () => {
  const { db, releaseId } = fresh();
  const p = { artworkSuggestion: { url: HOSTILE[0], source: 'lookup', match: null, foundAt: '2026-09-01T00:00:00Z' } };
  db.prepare('UPDATE releases SET payload_json = ? WHERE id = ?').run(JSON.stringify(p), releaseId);
  const res = autoCover.applySuggestedCover({ accountId: 'acct-1', releaseId, db });
  assert.deepEqual(res, { ok: true, applied: false, reason: 'unsafe artwork url' });
  assert.equal(payloadOf(db, releaseId).artworkUrl, undefined);
});

async function lookupWith(art, { userDataDir = null, two = false } = {}) {
  const { db, releaseId } = fresh();
  const fetched = [];
  const results = two
    ? [
      { artistName: 'Delia Marsh', collectionName: 'September', artworkUrl100: art, trackName: null },
      { artistName: 'Delia Marsh', collectionName: 'September', artworkUrl100: art, trackName: null },
    ]
    : [
      { artistName: 'Delia Marsh', trackName: 'September', collectionName: 'September - Single', artworkUrl100: art },
      { artistName: 'Someone Else', trackName: 'September', collectionName: 'September - Single', artworkUrl100: 'https://cdn.test/x-100x100bb.jpg' },
    ];
  const fetchImpl = async (url) => {
    fetched.push(String(url));
    return { ok: true, status: 200, json: async () => ({ results }), arrayBuffer: async () => new ArrayBuffer(0) };
  };
  const release = { id: releaseId, title: 'September', release_type: two ? 'album' : 'single', release_date: '2020-01-01', artistName: 'Delia Marsh', isrc: null };
  const res = await autoCover.runLookupForRelease({ accountId: 'acct-1', release, db, fetchImpl, userDataDir, now: new Date('2020-02-01') });
  return { res, p: payloadOf(db, releaseId), fetched };
}

test('lookup: an accepted https cover still applies (control)', async () => {
  const { res, p } = await lookupWith('https://cdn.test/a-100x100bb.jpg');
  assert.equal(res.applied, true);
  assert.match(p.artworkUrl, /^https:\/\/cdn\.test\/a-600x600bb\.jpg$/);
});

test('lookup: an accepted non-https cover downloads and stores nothing', async () => {
  for (const art of ['http://cdn.test/a-100x100bb.jpg', "https://cdn.test/a')-100x100bb.jpg"]) {
    const { res, p, fetched } = await lookupWith(art, { userDataDir: TEST_BASE });
    assert.equal(res.applied, false, art);
    assert.equal(p.artworkUrl, undefined, `no cover stored for ${art}`);
    assert.equal(fetched.length, 1, `only the search request, no cover download: ${fetched}`);
  }
});

test('lookup: an ambiguous non-https candidate stores no suggestion', async () => {
  const { res, p } = await lookupWith('http://cdn.test/a-100x100bb.jpg', { two: true });
  assert.equal(res.applied, false);
  assert.equal(p.artworkSuggestion, undefined);
  const ok = await lookupWith('https://cdn.test/a-100x100bb.jpg', { two: true });
  assert.ok(ok.p.artworkSuggestion && ok.p.artworkSuggestion.url, 'control: an https suggestion is stored');
});

test('capture extras: an Apple milestone artwork that is not https / sa-cover is dropped from the row', () => {
  const card = (insightId, artwork) => ({
    insightId, insightType: 'MILESTONE_STREAMS', insightText: 'A milestone', insightTextForCard: 'A milestone',
    localizedTimestamp: 'Sep 1, 2026', songName: 'September', artwork,
  });
  const data = { signals: { tagged: { milestones: [
    card('m1', HOSTILE[0]),
    card('m2', "https://x.test/a.jpg') ; x:url('"),
    card('m3', 'https://is1-ssl.mzstatic.com/image/thumb/x/600x600bb.jpg'),
  ] } } };
  const rows = extras.appleMilestoneRows(data);
  const by = Object.fromEntries(rows.map((r) => [r.insightId, r.artwork]));
  assert.equal(by.m1, null);
  assert.equal(by.m2, null);
  assert.equal(by.m3, 'https://is1-ssl.mzstatic.com/image/thumb/x/600x600bb.jpg');
});
