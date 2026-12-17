'use strict';

// Release 18 sync safety net, lane D: the read-only sync debug snapshot.
// Fake host / lease / journal sources; every source missing or failing gives
// nulls (never a throw); nothing secret- or identity-shaped survives.

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { debugSnapshot, journalWords, kindOf } = require('../electron/v2/sync/sync-debug');
const { findLeaks } = require('../electron/diagnostics-export');

const NOW = Date.UTC(2026, 9, 27, 12, 0, 0);

function stateDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE edition_writer_state (partition TEXT PRIMARY KEY, seq INTEGER NOT NULL, content_hash TEXT NOT NULL, file_sha256 TEXT, size_bytes INTEGER, writer_head TEXT NOT NULL, built_at TEXT NOT NULL);
    CREATE TABLE edition_reader_state (partition TEXT PRIMARY KEY, applied_seq INTEGER NOT NULL, applied_at TEXT NOT NULL, writer_head TEXT NOT NULL, as_of_json TEXT NOT NULL DEFAULT '{}', content_hash TEXT NOT NULL, row_count INTEGER NOT NULL DEFAULT 0);
    INSERT INTO edition_writer_state VALUES ('org', 3, '${'a'.repeat(64)}', 'f', 10, '090_x.sql', '2026-10-27T10:00:00Z');
    INSERT INTO edition_writer_state VALUES ('artist:acc1', 7, '${'b'.repeat(64)}', 'f', 10, '090_x.sql', '2026-10-27T10:01:00Z');
    INSERT INTO edition_reader_state VALUES ('artist:acc2:spotify', 4, '2026-10-27T09:00:00Z', '090_x.sql', '{}', '${'c'.repeat(64)}', 5);`);
  return db;
}

function fakes(extra = {}) {
  return {
    now: () => NOW,
    appVersion: () => '1.8.2',
    db: () => stateDb(),
    status: () => ({
      role: 'writer',
      heartbeat: { state: 'ok', at: '2026-10-27T11:59:00Z', lastOkAt: '2026-10-27T11:59:00Z', code: null, beats: 9, deviceId: 'dev-SECRET-1', orgId: 'org-SECRET-1', installId: 'inst-SECRET-1', evidenceWriter: 'x' },
      publisher: {
        state: 'error', nextRetryAt: '2026-10-27T12:05:00Z', lastError: { code: 'E_EDITION_PUBLISH', message: 'Bearer abcdefghijklmnop123456', at: '2026-10-27T11:00:00Z' },
        partitions: { 'artist:acc1': { seq: 6, sha256: 'z', objectPath: 'org-SECRET-1/artist/x.gz', serverPartition: 'srv-SECRET', committedAt: '2026-10-27T09:00:00Z', error: 'E_EDITION_SHRINK_LOCAL' } },
        pending: [{ partition: 'artist:acc1', seq: 7, uploaded: false }, { partition: 'weird key', seq: 1 }],
      },
      receiver: { partitions: { 'srv-key-1': { localPartition: 'artist:acc3', appliedSeq: 2, appliedAt: '2026-10-27T08:00:00Z', writerDeviceId: 'dev-SECRET-2', lastError: { code: 'E_EDITION_HASH', message: 'boom' } } } },
      serviceEditions: {
        publisher: { partitions: { 'artist:acc2:spotify': { state: 'publishing', seq: 5, leaseId: 'lease-SECRET', fence: 3, error: null } } },
        receiver: { partitions: { 'srv-2': { partition: 'artist:acc2:spotify', appliedSeq: 4, lastError: null } } },
      },
      writerLabel: 'Al’s SECRET Mac',
      deviceLabels: { d: 'Al’s SECRET Mac' },
      demotionHold: { kind: 'rejoin', partitions: ['artist:acc1'], at: '2026-10-27T07:00:00Z', backupPath: '/Users/al/SECRET/backup.sqlite' },
    }),
    leaseStatus: () => ({
      fetchedAt: NOW,
      error: null,
      services: {
        spotify: { holder: { user: 'Al SECRET', device: 'SECRET mini', artist: 'SECRET artist', startedAt: NOW - 60000, lastBeatAt: NOW - 1000, isMe: true, kind: 'capture' }, lastRun: { user: 'Bo SECRET', endedAt: NOW - 86400000 } },
        apple: { holder: null, lastRun: null },
      },
      mine: { orgId: 'org-SECRET-1', service: 'spotify', accountId: 'acc-SECRET', artistId: 'art-SECRET', leaseId: 'lease-SECRET', fence: 4, state: 'live', startedAt: NOW - 60000, hardCapAt: NOW + 60000, lastOkBeatAt: NOW - 1000, committing: false, headSeq: 5 },
    }),
    bundleJournal: () => ({ phase: 'committing', tool: 'merge', held: ['artist:acc4', 'nope'], args: { name: 'SECRET artist' }, by: 'al@example.com', pin: { token: 'sb_secret_AbCdEf0123456789xyz' }, createdAt: '2026-10-27T06:00:00Z', updatedAt: '2026-10-27T06:01:00Z' }),
    journalTail: (n) => [
      { at: '2026-10-27T10:00:00Z', kind: 'publish', code: null, partition: 'artist:acc1', seq: 6, detail: { rows: 3 }, message: 'x' },
      { at: '2026-10-27T10:30:00Z', kind: 'shrink', code: 'E_EDITION_SHRINK', partition: 'artist:acc1', seq: 7, detail: { lost: 40, why: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcdefghijkl' } },
      { at: '2026-10-27T10:40:00Z', kind: 'verify', code: 'E_EDITION_VERIFY', partition: 'org', seq: 3, detail: null },
      { at: '2026-10-27T10:50:00Z', kind: 'apply', code: 'E_EDITION_DECLINED', partition: 'artist:acc3', seq: 2, detail: null },
      { at: '2026-10-27T10:55:00Z', kind: 'pre-apply', code: 'E_SNAPSHOT_SKIPPED', partition: 'artist:acc3', seq: 2, detail: null },
    ].slice(-n),
    ...extra,
  };
}

test('kindOf: org / base / service', () => {
  assert.equal(kindOf('org'), 'org');
  assert.equal(kindOf('artist:a'), 'base');
  assert.equal(kindOf('artist:a:spotify'), 'service');
});

test('the snapshot joins writer/reader state, publishers and receivers per partition', () => {
  const s = debugSnapshot(fakes());
  assert.equal(s.ok, true);
  assert.equal(s.at, new Date(NOW).toISOString());
  assert.equal(s.role, 'writer');
  assert.equal(s.appVersion, '1.8.2');
  assert.deepEqual(s.heartbeat, { state: 'ok', at: '2026-10-27T11:59:00Z', lastOkAt: '2026-10-27T11:59:00Z', code: null, beats: 9 });
  assert.deepEqual(s.partitions.map((p) => [p.partition, p.kind]), [
    ['org', 'org'], ['artist:acc1', 'base'], ['artist:acc2:spotify', 'service'], ['artist:acc3', 'base'],
  ]);
  const acc1 = s.partitions.find((p) => p.partition === 'artist:acc1');
  assert.equal(acc1.published.seq, 7);
  assert.equal(acc1.published.serverSeq, 6);
  assert.equal(acc1.published.contentHash, 'b'.repeat(16));
  assert.equal(acc1.published.lastError.code, 'E_EDITION_SHRINK_LOCAL');
  assert.match(acc1.published.lastError.words, /held back/);
  assert.equal(acc1.received, null);
  const svc = s.partitions.find((p) => p.partition === 'artist:acc2:spotify');
  assert.equal(svc.received.seq, 4);
  assert.equal(svc.published.state, 'publishing');
  const acc3 = s.partitions.find((p) => p.partition === 'artist:acc3');
  assert.equal(acc3.received.seq, 2);
  assert.equal(acc3.received.lastError.code, 'E_EDITION_HASH');

  assert.deepEqual(s.pending.publisher.entries, [{ partition: 'artist:acc1', seq: 7, uploaded: false }]);
  assert.equal(s.pending.publisher.lastError.code, 'E_EDITION_PUBLISH');
  assert.deepEqual(s.pending.servicePublisher.map((p) => [p.partition, p.state]), [['artist:acc2:spotify', 'publishing']]);
  assert.deepEqual(s.pending.bundleJournal.held, ['artist:acc4']);
  assert.equal(s.pending.bundleJournal.phase, 'committing');

  assert.equal(s.leases.mine.service, 'spotify');
  assert.equal(s.leases.mine.headSeq, 5);
  assert.deepEqual(Object.keys(s.leases.team.services).sort(), ['apple', 'spotify']);
  assert.equal(s.leases.team.services.spotify.held, true);
  assert.equal(s.leases.team.services.apple.held, false);

  assert.deepEqual(s.holds.map((h) => h.kind), ['rejoin', 'bundle']);
  assert.equal(s.shrinkWarnings.length, 1);
  assert.equal(s.verifyFailures[0].partition, 'org');
  assert.equal(s.declined[0].code, 'E_EDITION_DECLINED');
  assert.equal(s.preApply[0].code, 'E_SNAPSHOT_SKIPPED');
  assert.equal(s.errors.length, 5);
  assert.equal(s.errors[0].words, null);
  assert.match(s.errors[2].words, /didn't check out/);
  assert.deepEqual(s.journal, s.errors);
  assert.deepEqual(s.unavailable, []);
});

test('no secret-, id- or label-shaped string survives in the snapshot', () => {
  const text = JSON.stringify(debugSnapshot(fakes()));
  assert.deepEqual(findLeaks(text), []);
  assert.ok(!/SECRET/.test(text), text.match(/.{40}SECRET.{20}/g));
  for (const v of ['al@example.com', 'abcdefghijklmnop123456', 'eyJzdWIiOiIxMjM0In0', 'AbCdEf0123456789xyz', '/Users/al']) assert.ok(!text.includes(v), v);
  for (const k of ['orgId', 'installId', 'deviceId', 'leaseId', 'accountId', 'artistId', 'objectPath', 'serverPartition', 'writerLabel', 'deviceLabels', 'backupPath']) {
    assert.ok(!text.includes(`"${k}"`), k);
  }
});

test('every source missing gives nulls, never a throw', () => {
  const none = { status: null, db: null, appVersion: null, leaseStatus: null, bundleJournal: null, journalTail: null, now: () => NOW };
  const s = debugSnapshot(none);
  assert.equal(s.ok, true);
  for (const k of ['role', 'heartbeat', 'appVersion', 'partitions', 'holds', 'shrinkWarnings', 'verifyFailures', 'declined', 'preApply', 'errors', 'journal', 'flags']) {
    assert.equal(s[k], null, k);
  }
  assert.deepEqual(s.leases, { mine: null, team: null });
  assert.deepEqual(s.pending, { publisher: null, servicePublisher: null, bundleJournal: null });
  assert.ok(s.unavailable.includes('status'));
});

test('every source throwing gives nulls too; an unreadable bundle journal reads as held', () => {
  const boom = () => { throw new Error('x'); };
  const s = debugSnapshot({ status: boom, db: boom, appVersion: boom, leaseStatus: boom, journalTail: boom, now: () => NOW,
    bundleJournal: () => { const e = new Error('bad'); e.code = 'E_BUNDLE_JOURNAL_CORRUPT'; throw e; } });
  assert.equal(s.partitions, null);
  assert.equal(s.errors, null);
  assert.deepEqual(s.pending.bundleJournal, { readable: false, code: 'E_BUNDLE_JOURNAL_CORRUPT' });
  assert.deepEqual(s.holds.map((h) => h.kind), ['bundle']);
  assert.ok(s.unavailable.includes('status') && s.unavailable.includes('journalTail'));
});

test('a database without the edition tables still answers, from the status alone', () => {
  const s = debugSnapshot(fakes({ db: () => new DatabaseSync(':memory:') }));
  assert.ok(s.unavailable.includes('edition_writer_state'));
  assert.ok(s.partitions.some((p) => p.partition === 'artist:acc1' && p.published.serverSeq === 6));
});

test('injected safety-net sources win over the journal-derived lists', () => {
  const s = debugSnapshot(fakes({ holds: () => [{ kind: 'shrink', partition: 'org' }], flags: () => ({ shrinkMode: 'warn', crosscheck: false }) }));
  assert.deepEqual(s.holds, [{ kind: 'shrink', partition: 'org' }]);
  assert.deepEqual(s.flags, { shrinkMode: 'warn', crosscheck: false });
});

test('journalWords: the newest n records in plain words, null when unreadable', () => {
  const tail = (n) => Array.from({ length: 300 }, (_, i) => ({ at: '2026-10-27T10:00:00Z', kind: 'apply', code: i % 2 ? 'E_EDITION_HASH' : null, partition: 'org', seq: i })).slice(-n);
  const w = journalWords(tail, 200);
  assert.equal(w.length, 200);
  assert.equal(w[199].seq, 299);
  assert.match(w[199].words, /intact/);
  assert.equal(journalWords(() => { throw new Error('x'); }), null);
});

// Verifier D5: a journal record written in warn mode reads as "went through".
test('journalWords: a safety-net record in warn mode gets the warn-mode words', () => {
  const recs = [
    { at: '2026-10-27T10:00:00Z', kind: 'verify', code: 'E_EDITION_VERIFY', partition: 'artist:acc1', seq: 3, detail: { check: 'hold', mode: 'warn' } },
    { at: '2026-10-27T10:00:01Z', kind: 'verify', code: 'E_EDITION_VERIFY', partition: 'artist:acc1', seq: 4, detail: { check: 'hold', mode: 'enforce' } },
    { at: '2026-10-27T10:00:02Z', kind: 'shrink', code: 'E_EDITION_SHRINK', partition: 'artist:acc1', seq: 5, detail: { mode: 'warn' } },
    { at: '2026-10-27T10:00:03Z', kind: 'shrink', code: 'E_EDITION_SHRINK_LOCAL', partition: 'artist:acc1', seq: 6, detail: { mode: 'warn' } },
  ];
  const w = journalWords((n) => recs.slice(-n), 10);
  assert.match(w[0].words, /was saved/);
  assert.match(w[1].words, /didn't check out/);
  assert.match(w[2].words, /was used/);
  assert.match(w[3].words, /shared anyway/);
});
