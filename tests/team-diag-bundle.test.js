'use strict';

// B5 — buildDiagBundle() golden shape test (electron/team/diag-bundle.js).
//
// Hermetic: a :memory: DB via connection.js singleton, plus a real temp log
// file so _readFilteredLogTail() exercises real fs.readFileSync rather than a
// mock. No electron/electron-log require.cache stub needed — diag-bundle.js
// takes an injected `log` instance and never imports the `electron` module.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { initDatabase, getDb, closeDatabase } = require('../electron/v2/db/connection');
const { buildDiagBundle, _renderSummaryText, _readFilteredLogTail } = require('../electron/team/diag-bundle');

// buildDiagBundle() falls back to require('electron-log') for its log path
// when no `log` is injected — on a dev machine that resolves to the REAL
// main.log, which would smuggle the host's actual (large, unrelated) log
// content into a supposedly-hermetic test. Always inject a stub `log` whose
// getFile() points at nothing, so these tests only ever see fixture content.
const NULL_LOG = { transports: { file: { getFile: () => null } } };

function freshDb() {
  closeDatabase();
  initDatabase(':memory:');
  const db = getDb();
  db.exec(`
    CREATE TABLE organizations (id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE accounts (
      id TEXT PRIMARY KEY, organization_id TEXT, name TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0, archived_at TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE account_platforms (
      id INTEGER PRIMARY KEY, account_id TEXT NOT NULL, platform_key TEXT NOT NULL,
      base_platform TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE daily_snapshots (
      id INTEGER PRIMARY KEY, account_id TEXT NOT NULL, platform_key TEXT NOT NULL,
      base_platform TEXT NOT NULL, snapshot_date TEXT NOT NULL, scraped_at TEXT NOT NULL,
      followers INTEGER, payload_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE sync_local_identity (
      id TEXT PRIMARY KEY CHECK (id = 'self'), peer_id TEXT NOT NULL, org_id TEXT NOT NULL,
      device_label TEXT NOT NULL DEFAULT '', paired_at TEXT NOT NULL
    );
    CREATE TABLE sync_peers (
      peer_id TEXT PRIMARY KEY, org_id TEXT NOT NULL, device_label TEXT NOT NULL DEFAULT '',
      schema_version INTEGER, last_seen_at TEXT, first_seen_at TEXT NOT NULL,
      is_current_member INTEGER NOT NULL DEFAULT 1, revoked_at TEXT
    );
    CREATE TABLE sync_oplog (id INTEGER PRIMARY KEY, table_name TEXT);
    CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL);

    INSERT INTO accounts (id, name, created_at, updated_at)
    VALUES
      ('acct-1', 'Elias Thorne', '2026-06-01T00:00:00.000Z', '2026-06-01T00:00:00.000Z'),
      ('acct-2', 'Delia Anne', '2026-06-01T00:00:00.000Z', '2026-06-01T00:00:00.000Z');

    INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers)
    VALUES
      ('acct-1', 'instagram', 'instagram', '2026-07-01', '2026-07-01T08:00:00.000Z', 1000),
      ('acct-1', 'instagram', 'instagram', '2026-07-05', '2026-07-05T08:00:00.000Z', 1200),
      ('acct-2', 'spotify',   'spotify',   '2026-07-05', '2026-07-05T09:00:00.000Z', 45000);

    INSERT INTO sync_local_identity (id, peer_id, org_id, device_label, paired_at)
    VALUES ('self', 'peer-self', 'org-1', 'This Mac', '2026-06-01T00:00:00.000Z');
    INSERT INTO sync_peers (peer_id, org_id, device_label, last_seen_at, first_seen_at)
    VALUES ('peer-self', 'org-1', 'This Mac', '2026-07-06T00:00:00.000Z', '2026-06-01T00:00:00.000Z');

    INSERT INTO schema_migrations (name, applied_at) VALUES
      ('001_init.sql', '2026-01-01T00:00:00.000Z'),
      ('040_org_identity_roles.sql', '2026-06-30T00:00:00.000Z');
  `);
  return db;
}

test('buildDiagBundle() with no db still returns the full shape (honest empty)', () => {
  closeDatabase();
  const bundle = buildDiagBundle(null, { log: NULL_LOG });
  assert.equal(typeof bundle.summaryText, 'string');
  assert.match(bundle.summaryText, /^=== Fanmetrics diagnostics ===/);
  assert.deepEqual(bundle.logTail, []);
  assert.equal(typeof bundle.generatedAt, 'string');
  assert.equal(bundle.peerId, null);
});

test('buildDiagBundle() renders every required section (A14 shape)', () => {
  const db = freshDb();
  const bundle = buildDiagBundle(db, { appVersion: '5.0.0', log: NULL_LOG });

  assert.match(bundle.summaryText, /^=== Fanmetrics diagnostics ===/);
  assert.match(bundle.summaryText, /app_version=5\.0\.0/);
  assert.match(bundle.summaryText, /peer_id=peer-self/);
  assert.match(bundle.summaryText, /--- headline counts ---/);
  assert.match(bundle.summaryText, /accounts=2/);
  assert.match(bundle.summaryText, /meshPeers=1/);
  assert.match(bundle.summaryText, /--- latest followers per account\+platform ---/);
  assert.match(bundle.summaryText, /--- schema migrations \(tail\) ---/);
  assert.match(bundle.summaryText, /040_org_identity_roles\.sql/);

  // Latest-followers table picks the NEWEST scraped_at row per (account,
  // platform) — 1200 (2026-07-05), not the stale 1000 (2026-07-01).
  assert.match(bundle.summaryText, /Elias Thorne\s+instagram\s+1200/);
  assert.match(bundle.summaryText, /Delia Anne\s+spotify\s+45000/);
  assert.doesNotMatch(bundle.summaryText, /\b1000\b/);

  assert.equal(bundle.peerId, 'peer-self');
  assert.equal(typeof bundle.generatedAt, 'string');
  assert.ok(Array.isArray(bundle.logTail));
});

test('buildDiagBundle() bundle carries no secret-shaped values (defense in depth)', () => {
  const db = freshDb();
  const bundle = buildDiagBundle(db, { appVersion: '5.0.0', log: NULL_LOG });
  const haystack = bundle.summaryText + '\n' + bundle.logTail.join('\n');

  // Mirrors electron/shared/log-redactor.js's SECRET_KEY_PATTERN plus the
  // Bearer-token scrub — the bundle must never surface anything matching
  // these even though the summary is generated fresh (not read from a raw
  // scrape), and the log tail is expected to already be redacted upstream.
  assert.doesNotMatch(haystack, /token|secret|password|apikey|api_key/i);
  assert.doesNotMatch(haystack, /Bearer\s+\S+/i);
  assert.doesNotMatch(haystack, /eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}/); // JWT-shaped
});

test('_readFilteredLogTail() filters to team|mesh|sync|relay|error and tails to N lines', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diag-bundle-log-'));
  const logPath = path.join(dir, 'main.log');
  const lines = [
    '[info] app started',
    '[info] team:sync:now begin',
    '[warn] mesh peer silent for 4 days',
    '[info] unrelated scraper line',
    '[error] relay publishDelta failed: network',
  ];
  fs.writeFileSync(logPath, lines.join('\n') + '\n', 'utf8');

  const tail = _readFilteredLogTail(logPath, 2);
  assert.equal(tail.length, 2);
  assert.ok(tail[0].includes('mesh peer silent'));
  assert.ok(tail[1].includes('relay publishDelta failed'));

  fs.rmSync(dir, { recursive: true, force: true });
});

test('_readFilteredLogTail() never throws on a missing file', () => {
  assert.deepEqual(_readFilteredLogTail('/no/such/path/main.log', 100), []);
  assert.deepEqual(_readFilteredLogTail(null, 100), []);
});

test('_renderSummaryText() produces the fixed-width followers table header', () => {
  const text = _renderSummaryText({
    generatedAt: '2026-07-06T00:00:00.000Z',
    appVersion: '5.0.0',
    peerId: 'peer-1',
    counts: { accounts: 1 },
    followersRows: [{ accountName: 'A', platformKey: 'instagram', followers: 10, scrapedAt: '2026-07-01T00:00:00.000Z' }],
    migrationsTail: [],
  });
  assert.match(text, /account\s+platform\s+followers\s+scraped_at/);
});
