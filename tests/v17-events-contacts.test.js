'use strict';

// B4: contact search read for the event sheet's contact field.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const ev = require('../electron/v2/write-models/events');
const rm = require('../electron/v2/read-models/events-read-model');

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-contacts-'));
process.on('exit', () => { try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

let n = 0;
function freshDb() {
  n += 1;
  const db = new DatabaseSync(path.join(BASE, `c-${n}.sqlite`));
  applyPragmas(db);
  runMigrations(db);
  return db;
}

test('listContacts matches name, email and org, literally, and skips removed rows', () => {
  const db = freshDb();
  const ctx = { db, now: '2026-10-01T15:00:00.000Z' };
  ev.upsertContact({ name: 'Dana Booker', email: 'dana@venue.com', org: 'Knuckleheads' }, ctx);
  ev.upsertContact({ name: 'Sam Promoter', email: 'sam@promo.io', org: 'Riot Room' }, ctx);
  ev.upsertContact({ name: '100% Real' }, ctx);
  const gone = ev.upsertContact({ name: 'Danny Gone', email: 'danny@x.com' }, ctx).contact;
  db.prepare('UPDATE event_contacts SET deleted_at = ? WHERE id = ?').run('2026-10-01T00:00:00.000Z', gone.id);

  const names = (q, limit) => rm.listContacts({ q, limit }, ctx).contacts.map((c) => c.name);
  assert.deepEqual(names('dan'), ['Dana Booker']);
  assert.deepEqual(names('PROMO.IO'), ['Sam Promoter']);
  assert.deepEqual(names('riot'), ['Sam Promoter']);
  assert.deepEqual(names('%'), ['100% Real']);
  assert.deepEqual(names('_'), []);
  assert.equal(names('', 2).length, 2);
  assert.equal(names('', 99).length, 3);
  const c = rm.listContacts({ q: 'dana' }, ctx).contacts[0];
  assert.deepEqual(Object.keys(c).sort(), ['email', 'id', 'name', 'org']);
});

test('listContacts ranks name-prefix, then word-start, then other matches; ties newest first', () => {
  const db = freshDb();
  const at = (d) => ({ db, now: `2026-10-0${d}T10:00:00.000Z` });
  ev.upsertContact({ name: 'Aardvark Annex' }, at(1));
  ev.upsertContact({ name: 'Bob', email: 'ann@x.com' }, at(2));
  ev.upsertContact({ name: 'Zed Ann' }, at(3));
  ev.upsertContact({ name: 'Annie' }, at(4));
  ev.upsertContact({ name: 'Old Ann Lee' }, at(1));
  ev.upsertContact({ name: 'Anna' }, at(2));
  const names = (q) => rm.listContacts({ q }, { db }).contacts.map((c) => c.name);
  // prefix: Annie (newer) before Anna; word-start: Zed Ann (newest), then Aardvark/Old Ann (same age, by name); email-only match last
  assert.deepEqual(names('ann'), ['Annie', 'Anna', 'Zed Ann', 'Aardvark Annex', 'Old Ann Lee', 'Bob']);
});

test('listContacts blank search lists newest first', () => {
  const db = freshDb();
  ev.upsertContact({ name: 'Alpha' }, { db, now: '2026-10-01T10:00:00.000Z' });
  ev.upsertContact({ name: 'Charlie' }, { db, now: '2026-10-03T10:00:00.000Z' });
  ev.upsertContact({ name: 'Bravo' }, { db, now: '2026-10-02T10:00:00.000Z' });
  assert.deepEqual(rm.listContacts({ q: '' }, { db }).contacts.map((c) => c.name), ['Charlie', 'Bravo', 'Alpha']);
  assert.equal(rm.listContacts({ q: '', limit: 0 }, { db }).contacts.length, 1);
});

test('listContacts ignores case and accents in both directions', () => {
  const db = freshDb();
  const ctx = { db };
  ev.upsertContact({ name: '\u00c9mile Ortiz' }, ctx);
  ev.upsertContact({ name: 'Zo\u00eb' }, ctx);
  ev.upsertContact({ name: 'Jose', org: 'Caf\u00e9 Roma' }, ctx);
  const names = (q) => rm.listContacts({ q }, ctx).contacts.map((c) => c.name);
  assert.deepEqual(names('\u00e9mile'), ['\u00c9mile Ortiz']);
  assert.deepEqual(names('emile'), ['\u00c9mile Ortiz']);
  assert.deepEqual(names('\u00c9MILE'), ['\u00c9mile Ortiz']);
  assert.deepEqual(names('ZO\u00cb'), ['Zo\u00eb']);
  assert.deepEqual(names('zoe'), ['Zo\u00eb']);
  assert.deepEqual(names('cafe'), ['Jose']);
});
