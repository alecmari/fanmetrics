'use strict';
// D1: a hand-uploaded (data: URL) cover must never be overwritten by an
// automatic capture/lookup cover, or hold hash v2 raises a hold after every sweep.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'r183-datacover-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => BASE } },
};
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertRelease, setReleaseArtwork } = require('../electron/v2/write-models/releases');
const autoCover = require('../electron/covers/auto-cover');
process.on('exit', () => { try { closeDatabase(); } catch (_) {} try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) {} });

let n = 0;
function setup() {
  closeDatabase(); n++;
  bootstrap(path.join(BASE, `d-${n}.sqlite`));
  upsertAccount({ id: 'a1', name: 'Delia Marsh' });
  const r = upsertRelease({ accountId: 'a1', title: 'September', releaseType: 'single', releaseDate: '2020-01-01', payload: {} });
  return r.id;
}
const payloadOf = (id) => JSON.parse(getDb().prepare('SELECT payload_json FROM releases WHERE id=?').get(id).payload_json);
const DATA = 'data:image/png;base64,AAAA';

test('upload marks the cover manual; capture cannot overwrite it', () => {
  const id = setup();
  setReleaseArtwork({ accountId: 'a1', releaseId: id, artworkUrl: DATA });
  assert.equal(payloadOf(id).artworkSource, 'manual');
  const res = autoCover.applyCover({ accountId: 'a1', releaseId: id, artworkUrl: 'https://is1.mzstatic.com/x.jpg', source: 'capture' });
  assert.equal(res.applied, false);
  assert.equal(payloadOf(id).artworkUrl, DATA);
});

test('legacy data: cover with no artworkSource is protected from capture', () => {
  const id = setup();
  getDb().prepare('UPDATE releases SET payload_json=? WHERE id=?').run(JSON.stringify({ artworkUrl: DATA }), id);
  const res = autoCover.applyCover({ accountId: 'a1', releaseId: id, artworkUrl: 'https://is1.mzstatic.com/x.jpg', source: 'capture' });
  assert.equal(res.applied, false);
  assert.equal(payloadOf(id).artworkUrl, DATA);
  // a manual write still wins
  const m = autoCover.applyCover({ accountId: 'a1', releaseId: id, artworkUrl: 'https://example.com/m.jpg', source: 'manual' });
  assert.equal(m.applied, true);
});

test('clearing the cover removes artworkSource so capture can fill again', () => {
  const id = setup();
  setReleaseArtwork({ accountId: 'a1', releaseId: id, artworkUrl: DATA });
  setReleaseArtwork({ accountId: 'a1', releaseId: id, artworkUrl: null });
  const p = payloadOf(id);
  assert.equal(p.artworkUrl, undefined);
  assert.equal(p.artworkSource, undefined);
  const res = autoCover.applyCover({ accountId: 'a1', releaseId: id, artworkUrl: 'https://is1.mzstatic.com/x.jpg', source: 'capture' });
  assert.equal(res.applied, true);
});
