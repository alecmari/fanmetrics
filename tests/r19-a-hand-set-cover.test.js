'use strict';

// 1.9 Plan A task 6 (fix round 1, verifier V3): one rule decides what a cover
// set by hand is. The automatic cover chain (electron/covers/auto-cover.js
// applyCover) never overwrites it, and the demotion hold (edition-build, hold
// v3) counts it as a person's edit. If the two ever disagree, a capture cover
// either replaces a hand cover with no hold, or raises a hold for a cover the
// capture itself replaced. This test drives the REAL applyCover over a real
// database for every shape of stored cover and fails when the hold's rule says
// otherwise. Revised ruling: a data: URL is a person's upload whatever its source
// label says (uploads before 1.8.3 kept the label 'capture'), so it is hand-set.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'hand-set-cover-'));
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
const { isHandSetCover } = require('../electron/covers/hand-set-cover');
const build = require('../electron/v2/sync/edition-build');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* ignore */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

const DATA = 'data:image/png;base64,AAAA';
const HTTP = 'https://example.invalid/cover.jpg';
// [stored cover, hand-set?]
const SHAPES = [
  [{}, false],
  [{ artworkUrl: HTTP, artworkSource: 'manual' }, true],
  [{ artworkUrl: DATA, artworkSource: 'manual' }, true],
  [{ artworkUrl: DATA }, true],
  [{ artworkUrl: 'DATA:image/png;base64,BBBB' }, true],
  [{ artworkUrl: DATA, artworkSource: '' }, true],
  [{ artworkUrl: DATA, artworkSource: 'capture' }, true],
  [{ artworkUrl: DATA, artworkSource: 'lookup' }, true],
  [{ artworkUrl: HTTP }, false],
  [{ artworkUrl: HTTP, artworkSource: 'capture' }, false],
  [{ artworkUrl: HTTP, artworkSource: 'lookup' }, false],
  [{ artworkSource: 'manual' }, true],
];

test('the hold and the automatic cover chain agree on what a cover set by hand is', () => {
  bootstrap(path.join(TEST_BASE, 'covers.sqlite'));
  const db = getDb();
  upsertAccount({ id: 'acct-1', name: 'Delia Marsh' });
  const holdRule = build._internal.handSetCover;
  SHAPES.forEach(([shape, handSet], i) => {
    const { id } = upsertRelease({ accountId: 'acct-1', title: `Song ${i}`, releaseType: 'single', releaseDate: '2020-01-01', payload: {} });
    db.prepare('UPDATE releases SET payload_json = ? WHERE id = ?').run(JSON.stringify(shape), id);
    const r = autoCover.applyCaptureArtwork({ accountId: 'acct-1', releaseId: id, artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/x/600x600bb.jpg', db });
    const refused = !!(r && r.applied === false && r.reason === 'manual cover is never overwritten');
    const label = JSON.stringify(shape);
    assert.equal(refused, handSet, `the capture's refusal follows the ruled rule: ${label}`);
    assert.equal(isHandSetCover(shape), refused, `shared rule vs the capture's refusal: ${label}`);
    assert.equal(holdRule(shape), refused, `the hold's rule vs the capture's refusal: ${label}`);
  });
});

test('the hold uses the shared rule itself (one function, not a copy)', () => {
  assert.equal(build._internal.handSetCover, isHandSetCover);
});
