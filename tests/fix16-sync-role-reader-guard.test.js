'use strict';

// fix16 sync-role: the owner-tool reader guard fails CLOSED.
//   roles-welcome-r2-2  a corrupt / empty / BOM role file reads as 'reader', and
//                       only revocation evidence (or sign-out) forgets the role.
//   merge-move-r2-7     with no remembered role, a Mac that shares numbers with
//                       the team or has received editions is a reader until the
//                       server says otherwise.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// The same minimal stub opt-b5-tools-hardening uses to load ipc-handlers.
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'fix16-reader-guard-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE, getName: () => 'test', getVersion: () => '0.0.0' } },
};
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
const H = require('../electron/ipc-handlers');

const host = (role) => ({ status: () => ({ role }) });
const none = () => ({ editionSync: false, received: false });
const roleFile = (tag) => path.join(fs.mkdtempSync(path.join(os.tmpdir(), `sa-guard-${tag}-`)), 'edition-last-role.json');

test('roles-welcome-r2-2: an unreadable role file keeps a reader read-only', () => {
  for (const [label, body] of [['corrupt', '{'], ['empty', ''], ['garbage role', JSON.stringify({ role: 'admin' })], ['null', 'null']]) {
    const file = roleFile('bad');
    fs.writeFileSync(file, body);
    const r = H._ownerToolReaderRefusal(host('off'), file, none);
    assert.ok(r && r.code === 'E_READER_READ_ONLY', `${label} file must refuse`);
  }
  const bom = roleFile('bom');
  fs.writeFileSync(bom, `﻿${JSON.stringify({ role: 'reader' })}`);
  assert.equal(H._ownerToolReaderRefusal(host('off'), bom, none).code, 'E_READER_READ_ONLY');
  fs.writeFileSync(bom, `﻿${JSON.stringify({ role: 'writer' })}`);
  assert.equal(H._ownerToolReaderRefusal(host('off'), bom, none), null, 'a BOM writer file still reads as writer');
});

test('roles-welcome-r2-2: unresolved identity states keep the remembered role; revocation forgets it', () => {
  const file = roleFile('states');
  const keep = ['not_member', 'membership_inactive', 'seat_missing', 'device_not_enrolled', 'identity_unresolved', 'loading', 'offline', 'toString'];
  for (const identityState of keep) {
    fs.writeFileSync(file, JSON.stringify({ role: 'reader' }));
    assert.equal(H._onTeamStatusForRole({ authState: 'signed-in', identityState }, file), false, identityState);
    assert.equal(H._ownerToolReaderRefusal(host('off'), file, none).code, 'E_READER_READ_ONLY', identityState);
  }
  for (const identityState of ['membership_revoked', 'device_revoked']) {
    fs.writeFileSync(file, JSON.stringify({ role: 'reader' }));
    assert.equal(H._onTeamStatusForRole({ authState: 'signed-in', identityState }, file), true, identityState);
    assert.equal(fs.existsSync(file), false);
  }
});

test('merge-move-r2-7: no remembered role + sharing on or received editions = reader', () => {
  const file = roleFile('signals');
  assert.equal(H._ownerToolReaderRefusal(host('off'), file, () => ({ editionSync: true, received: false })).code, 'E_READER_READ_ONLY');
  assert.equal(H._ownerToolReaderRefusal(host('off'), file, () => ({ editionSync: false, received: true })).code, 'E_READER_READ_ONLY');
  assert.equal(H._ownerToolReaderRefusal(null, file, () => ({ editionSync: false, received: true })).code, 'E_READER_READ_ONLY');
  // Settings unreadable (sharing state unknown) + received rows: still a reader.
  assert.equal(H._ownerToolReaderRefusal(host('off'), file, () => ({ received: true })).code, 'E_READER_READ_ONLY');
  // A solo Mac (never shared, never received) and a confirmed writer are allowed.
  assert.equal(H._ownerToolReaderRefusal(host('off'), roleFile('solo'), none), null);
  assert.equal(H._ownerToolReaderRefusal(host('writer'), roleFile('w'), () => ({ editionSync: true, received: true })), null);
  const w = roleFile('w2');
  H._ownerToolReaderRefusal(host('writer'), w, none);
  assert.equal(H._ownerToolReaderRefusal(host('off'), w, () => ({ editionSync: true, received: false })), null, 'a remembered writer booting is allowed');
});

// critic C3: a Mac that was once a reader is not locked out of its owner tools
// for good once nothing can land on it any more.
test('C3: sharing switched off or signed out releases the owner tools', () => {
  const file = roleFile('c3');
  H._ownerToolReaderRefusal(host('reader'), file, none);
  assert.equal(H._ownerToolReaderRefusal(host('off'), file, none).code, 'E_READER_READ_ONLY', 'remembered reader');
  // Sharing switched off: the role file goes; received rows no longer refuse.
  H._onSettingsPatchForRole({ editionSync: false }, file);
  assert.equal(H._ownerToolReaderRefusal(host('off'), file, () => ({ editionSync: false, sharingOff: true, received: true }), () => true), null);
  // Signed out: the edition host cannot run now; the edit is recorded so the
  // team's data replaces it after the next sign-in (see the test below).
  assert.equal(H._ownerToolReaderRefusal(null, file, () => ({ editionSync: true, signedOut: true, received: true }), () => true), null);
  // Signed back in with sharing on: a reader again until the server answers.
  assert.equal(H._ownerToolReaderRefusal(host('off'), file, () => ({ editionSync: true, received: true })).code, 'E_READER_READ_ONLY');
  // The default signals carry the sign-out and sharing-off facts.
  assert.deepEqual(Object.keys(H._editionReaderSignals()).sort(), ['editionSync', 'received', 'sharingOff', 'signedOut']);
});

// merge-move-r2-7 (revision 3): the release above must not let the team's
// editions later resume over the local edit. An owner tool allowed over
// received rows is recorded first (the edition service then re-applies the
// team's data in full on re-join); when it cannot be recorded, it is refused.
test('merge-move-r2-7: an owner tool released over received rows is recorded, or refused', () => {
  const file = roleFile('mark');
  let marks = 0;
  const mark = () => { marks += 1; return true; };
  assert.equal(H._ownerToolReaderRefusal(host('off'), file, () => ({ sharingOff: true, received: true }), mark), null);
  assert.equal(marks, 1, 'sharing off over received rows: recorded');
  assert.equal(H._ownerToolReaderRefusal(null, file, () => ({ editionSync: true, signedOut: true, received: true }), mark), null);
  assert.equal(marks, 2, 'signed out over received rows: recorded');
  assert.equal(H._ownerToolReaderRefusal(host('off'), roleFile('mark-solo'), none, mark), null);
  assert.equal(marks, 2, 'nothing received: nothing to record');
  assert.equal(H._ownerToolReaderRefusal(host('off'), file, () => ({ sharingOff: true, received: true }), () => false).code, 'E_READER_READ_ONLY', 'unrecorded: refused');
  assert.equal(H._ownerToolReaderRefusal(host('off'), file, () => ({ sharingOff: true, received: true }), () => { throw new Error('disk'); }).code, 'E_READER_READ_ONLY');
  // The default recorder writes the marker the edition service reads, with a
  // snapshot of the received rows. With no database there is no snapshot, so
  // the tool is refused (fail closed, sync-role2 rev 2 critic C6).
  const marker = path.join(TEST_BASE, 'editions', 'local-edits.json');
  fs.rmSync(marker, { force: true });
  assert.equal(H._ownerToolReaderRefusal(host('off'), file, () => ({ sharingOff: true, received: true })).code, 'E_READER_READ_ONLY', 'no database: refused');
  assert.equal(fs.existsSync(marker), false);
  const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
  bootstrap(path.join(TEST_BASE, 'guard.db'));
  try {
    assert.equal(H._ownerToolReaderRefusal(host('off'), file, () => ({ sharingOff: true, received: true })), null);
    assert.equal(fs.existsSync(marker), true);
    const doc = JSON.parse(fs.readFileSync(marker, 'utf8'));
    assert.deepEqual(doc.received, {}, 'a snapshot was taken (nothing received in this fixture)');
    assert.deepEqual(doc.fingerprints, {});
  } finally { closeDatabase(); }
});
