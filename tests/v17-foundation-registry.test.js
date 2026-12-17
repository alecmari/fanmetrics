'use strict';

// 1.7 data foundation (D-17-1 / D-17-3): every table migrations 066-070 create
// is classified in the edition registry (LOCAL_ONLY with the D-17-1 reason),
// and every one of those files is in the migration compat registry as
// additive. Fails the moment a 1.7 table or file is added without a class.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { _extractDeclaredTables } = require('../electron/v2/db/migrate');
const reg = require('../electron/v2/sync/edition-tables');
const compat = require('../electron/v2/sync/migration-compat');

const SCHEMA_DIR = path.resolve(__dirname, '..', 'electron', 'v2', 'db', 'schema');
const FOUNDATION = fs.readdirSync(SCHEMA_DIR).filter((f) => /^(06[6-9]|070)_.*\.sql$/.test(f)).sort();
const tablesOf = (f) => _extractDeclaredTables(fs.readFileSync(path.join(SCHEMA_DIR, f), 'utf8'));

test('the 1.7 foundation files exist (066 events, 068 calendar sync at least)', () => {
  assert.ok(FOUNDATION.includes('066_events.sql'));
  assert.ok(FOUNDATION.includes('068_calendar_sync.sql'));
});

test('every table created by 066-070 is LOCAL_ONLY with the D-17-1 reason', () => {
  for (const f of FOUNDATION) {
    const tables = tablesOf(f);
    assert.ok(tables.length, `${f} declares no table`);
    for (const t of tables) {
      assert.equal(reg.classify(t), 'LOCAL_ONLY', `${t} (${f}) is unclassified or travels`);
      assert.match(String(reg.LOCAL_ONLY_REASONS[t] || ''), /^D-17-1: /, `${t} (${f}) lacks the D-17-1 reason`);
    }
  }
});

test('every 066-070 file is in the migration compat registry as additive', () => {
  for (const f of FOUNDATION) {
    assert.ok(compat.MIGRATIONS[f], `${f} missing from migration-compat`);
    assert.equal(compat.MIGRATIONS[f].kind, 'additive', `${f} is not additive`);
  }
});

test('the events and calendar tables are exactly the ones this layer owns', () => {
  assert.deepEqual(tablesOf('066_events.sql').sort(), ['event_contacts', 'event_links', 'event_listings', 'events']);
  assert.deepEqual(tablesOf('068_calendar_sync.sql').sort(), ['calendar_raw_events', 'calendar_sources', 'calendar_sync_state']);
});
