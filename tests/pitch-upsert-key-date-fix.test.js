'use strict';

// PL-2 / PL-4 / ST-20 (1.0.2 register, Tier-1 corruption stoppers) —
// electron/v2/write-models/pitches.js.
//
// PL-2: the pitch_submissions UNIQUE key only NULL-coalesced playlist_name and
// date_pitched. curator_name and track_title were bound raw, so SQLite (which
// treats NULL as DISTINCT in a UNIQUE index) never matched two captures of the
// same anonymous-curator pitch on ON CONFLICT — every re-capture minted a
// fresh duplicate row instead of correcting the existing one. Fixed by
// coalescing all four key components to the same '' sentinel already used for
// playlist_name/date_pitched, plus a ST-14-style self-heal that migrates ONE
// pre-fix NULL-keyed row onto the new '' key on the next capture that would
// have collided with it (re-capture heals, doesn't worsen — same pattern as
// ST-14 in write-models/comments.js).
//
// PL-4: date_pitched/date_resolved were bound verbatim with no format
// normalization, so SubmitHub's relative-phrase / absolute-with-year strings
// ("a year ago", "Sep 22, 2025") landed raw in the DB. Fixed with a dedicated
// write-boundary normalizer (mirrors HARD-020's shaper-level rule): absolute
// dates normalize to ISO YYYY-MM-DD, relative phrases normalize to null
// (never a guessed date).
//
// ST-20: recordPitchStatusEvent was a bare INSERT against migration 031's
// 8-column UNIQUE EXPRESSION index with no ON CONFLICT handling — two
// logically identical events landing in the same millisecond threw
// SQLITE_CONSTRAINT and (because this runs inside sync-import's transaction)
// rolled back the ENTIRE commit. Fixed by catching the UNIQUE violation as a
// benign dedupe no-op.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'pitch-upsert-key-date-fix-'));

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
    exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  };
} catch (_) { /* not installed — fine */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const {
  upsertPitchSubmission,
  recordPitchStatusEvent,
} = require('../electron/v2/write-models/pitches');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ─────────────────────────────────────────────────────────────────────────────
// PL-2: curator_name/track_title NULL-coalescing
// ─────────────────────────────────────────────────────────────────────────────

test('PL-2: two captures of the same anonymous-curator pitch collapse to ONE row (not a duplicate)', () => {
  freshDb();
  upsertAccount({ id: 'acc-pl2-a', name: 'Artist' });

  const capture = () => upsertPitchSubmission({
    accountId: 'acc-pl2-a', platformKey: 'submithub',
    // curatorName/trackTitle both absent — the exact anonymous-curator shape
    // PL-2 described (SubmitHub often doesn't expose either at capture time).
    curatorName: null, trackTitle: null,
    playlistName: 'Chill Vibes', datePitched: '2026-01-01',
    status: 'pending',
  });

  const r1 = capture();
  assert.equal(r1.inserted, true, 'first capture inserts');
  const r2 = capture();
  assert.equal(r2.inserted, false, 'second identical capture updates in place, not a fresh insert');

  const rows = getDb().prepare(
    'SELECT * FROM pitch_submissions WHERE account_id = ?'
  ).all('acc-pl2-a');
  assert.equal(rows.length, 1, 'exactly one row — no duplicate from the NULL-key bug');
  assert.equal(rows[0].curator_name, '', 'curator_name normalized to the "" sentinel, not raw NULL');
  assert.equal(rows[0].track_title, '', 'track_title normalized to the "" sentinel, not raw NULL');
});

test('PL-2 self-heal: a pre-fix row with raw NULL curator_name/track_title migrates onto the new key on next capture', () => {
  freshDb();
  upsertAccount({ id: 'acc-pl2-b', name: 'Artist' });
  const db = getDb();

  // Simulate a row written by the PRE-FIX code path: raw NULL curator_name/
  // track_title (not the '' sentinel), exactly what the old upsertPitchSubmission
  // stored before this fix.
  db.prepare(`
    INSERT INTO pitch_submissions
      (account_id, platform_key, curator_name, playlist_name, track_title,
       date_pitched, status, source, payload_json)
    VALUES (?, 'submithub', NULL, 'Chill Vibes', NULL, '2026-01-01', 'pending', 'extension', '{}')
  `).run('acc-pl2-b');
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM pitch_submissions WHERE account_id=?').get('acc-pl2-b').n,
    1
  );

  // A new capture of the SAME real-world pitch (still no curator/track known)
  // must heal the existing row in place, not add a second row.
  const res = upsertPitchSubmission({
    accountId: 'acc-pl2-b', platformKey: 'submithub',
    curatorName: null, trackTitle: null,
    playlistName: 'Chill Vibes', datePitched: '2026-01-01',
    status: 'accepted', feedback: 'Added!',
  });

  const rows = db.prepare('SELECT * FROM pitch_submissions WHERE account_id = ?').all('acc-pl2-b');
  assert.equal(rows.length, 1, 'self-heal collapsed the pre-fix row onto the new key — no duplicate');
  assert.equal(rows[0].curator_name, '', 'healed to the "" sentinel');
  assert.equal(rows[0].track_title, '', 'healed to the "" sentinel');
  assert.equal(rows[0].status, 'accepted', 'the healed row received this capture\'s new status');
  assert.equal(res.inserted, false, 'reported as an update (healed row), not a fresh insert');
});

// W6: LIMIT 1 in the self-heal bounds a single CALL, not the sequence of
// calls. A cluster of N pre-fix NULL-keyed duplicates (verified against the
// owner's live DB — e.g. groover/'Middle of Nowhere' with 3 rows,
// submithub/'Paper Lanterns' with 2) drives capture 1 to heal row A onto the
// '' sentinel key, then capture 2 to select a DIFFERENT stale row (B) still
// carrying raw NULL and try to move it onto the now-occupied '' key. Before
// the `UPDATE OR IGNORE` fix, that second UPDATE threw SQLITE_CONSTRAINT —
// and because upsertPitchSubmission runs inside sync-import's commit
// transaction with no per-row try/catch, that throw aborted the ENTIRE
// import. This test reproduces the live 3-row cluster shape and drives THREE
// sequential captures through it.
test('W6: a 3-row pre-fix duplicate cluster never throws across sequential captures — exactly one row ends up at the sentinel key', () => {
  freshDb();
  upsertAccount({ id: 'acc-w6-cluster', name: 'Artist' });
  const db = getDb();

  // Seed 3 pre-fix rows sharing (account, platform, playlist_name,
  // date_pitched) with curator_name/track_title as raw NULL — exactly the
  // shape a pre-fix capture-and-recapture cycle would have produced before
  // curator_name/track_title were NULL-coalesced at all.
  const seed = db.prepare(`
    INSERT INTO pitch_submissions
      (account_id, platform_key, curator_name, playlist_name, track_title,
       date_pitched, status, source, payload_json)
    VALUES (?, 'groover', NULL, 'Middle of Nowhere', NULL, '2026-02-01', 'pending', 'extension', '{}')
  `);
  seed.run('acc-w6-cluster');
  seed.run('acc-w6-cluster');
  seed.run('acc-w6-cluster');
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM pitch_submissions WHERE account_id=?').get('acc-w6-cluster').n,
    3,
    'seeded the 3-row pre-fix cluster'
  );

  const statuses = ['pending', 'accepted', 'accepted'];
  const results = [];
  for (let i = 0; i < 3; i++) {
    // None of these three sequential captures may throw — that's the whole
    // defect. assert.doesNotThrow makes the failure mode explicit rather than
    // letting an uncaught exception fail the test with a less legible trace.
    assert.doesNotThrow(() => {
      results.push(upsertPitchSubmission({
        accountId: 'acc-w6-cluster', platformKey: 'groover',
        curatorName: null, trackTitle: null,
        playlistName: 'Middle of Nowhere', datePitched: '2026-02-01',
        status: statuses[i], feedback: `pass-${i}`,
      }));
    }, `capture ${i + 1} of 3 against the cluster must not throw`);
  }

  for (const r of results) {
    assert.ok(r && r.ok, 'every sequential capture returns a truthy ok result, never a swallowed failure');
  }

  const allRows = db.prepare('SELECT * FROM pitch_submissions WHERE account_id = ?').all('acc-w6-cluster');
  assert.equal(allRows.length, 3, 'the cluster is neither collapsed nor duplicated further — still 3 rows total');

  const sentinelRows = allRows.filter((r) => r.curator_name === '' && r.track_title === '');
  assert.equal(sentinelRows.length, 1, 'exactly ONE row holds the ("","") sentinel key — no UNIQUE collision occurred');
  assert.equal(sentinelRows[0].status, 'accepted', 'the sentinel row carries the LAST capture\'s status');
  assert.equal(sentinelRows[0].feedback, 'pass-2', 'the sentinel row carries the LAST capture\'s feedback');

  const orphanRows = allRows.filter((r) => r.curator_name === null && r.track_title === null);
  assert.equal(orphanRows.length, 2, 'the other 2 pre-fix rows remain untouched raw-NULL orphans, per the OR IGNORE no-op — not merged, not thrown away');
});

test('PL-2: a real curator name is never coalesced (only NULL triggers the sentinel/self-heal path)', () => {
  freshDb();
  upsertAccount({ id: 'acc-pl2-c', name: 'Artist' });

  upsertPitchSubmission({
    accountId: 'acc-pl2-c', platformKey: 'groover',
    curatorName: 'Jane Curator', trackTitle: 'September',
    playlistName: 'Indie Picks', datePitched: '2026-05-01',
    status: 'pending',
  });
  const rows = getDb().prepare('SELECT * FROM pitch_submissions WHERE account_id = ?').all('acc-pl2-c');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].curator_name, 'Jane Curator', 'a real value is stored verbatim, never sentinel-mangled');
  assert.equal(rows[0].track_title, 'September');
});

// ─────────────────────────────────────────────────────────────────────────────
// PL-4: date normalization at the write boundary
// ─────────────────────────────────────────────────────────────────────────────

test('PL-4: an absolute date with a year normalizes to ISO YYYY-MM-DD', () => {
  freshDb();
  upsertAccount({ id: 'acc-pl4-a', name: 'Artist' });
  upsertPitchSubmission({
    accountId: 'acc-pl4-a', platformKey: 'submithub',
    curatorName: 'Cur', trackTitle: 'T', playlistName: 'P',
    datePitched: null, dateResolved: 'Sep 22, 2025',
    status: 'accepted',
  });
  const row = getDb().prepare('SELECT * FROM pitch_submissions WHERE account_id=?').get('acc-pl4-a');
  assert.equal(row.date_resolved, '2025-09-22', 'absolute date parsed and normalized to ISO');
});

test('PL-4: an unanchored relative phrase normalizes to null, never a guessed date or mangled string', () => {
  freshDb();
  upsertAccount({ id: 'acc-pl4-b', name: 'Artist' });
  for (const raw of ['a year ago', '4 months ago', 'yesterday', 'just now']) {
    upsertPitchSubmission({
      accountId: 'acc-pl4-b', platformKey: 'submithub',
      curatorName: `Cur-${raw}`, trackTitle: 'T', playlistName: 'P',
      datePitched: null, dateResolved: raw,
      status: 'accepted',
    });
  }
  const rows = getDb().prepare('SELECT date_resolved FROM pitch_submissions WHERE account_id=?').all('acc-pl4-b');
  assert.equal(rows.length, 4);
  for (const r of rows) {
    assert.equal(r.date_resolved, null, `relative phrase must store null, never a raw/mangled string`);
  }
});

test('PL-4: an already-ISO date passes through unchanged (idempotent)', () => {
  freshDb();
  upsertAccount({ id: 'acc-pl4-c', name: 'Artist' });
  upsertPitchSubmission({
    accountId: 'acc-pl4-c', platformKey: 'groover',
    curatorName: 'Cur', trackTitle: 'T', playlistName: 'P',
    datePitched: '2026-05-01', dateResolved: '2026-05-09T00:00:00.000Z',
    status: 'accepted',
  });
  const row = getDb().prepare('SELECT * FROM pitch_submissions WHERE account_id=?').get('acc-pl4-c');
  assert.equal(row.date_pitched, '2026-05-01');
  assert.equal(row.date_resolved, '2026-05-09', 'ISO timestamp sliced to YYYY-MM-DD');
});

// ─────────────────────────────────────────────────────────────────────────────
// W8: _normalizePitchDate's absolute-date fallback must be host-TZ-independent.
// Date.parse('Sep 22, 2025') interprets a date-only, offset-less string in the
// HOST's local timezone; reading it back with getUTC* accessors then silently
// shifts the calendar day for any host west of UTC. Since date_pitched is part
// of the pitch_submissions UNIQUE key, that shift meant the SAME CSV imported
// on two machines in different timezones minted two different keys — i.e.
// duplicate rows. The fix reconstructs the date arithmetically via Date.UTC
// from regex-parsed calendar components, so it cannot depend on process.env.TZ.
// This can only be proven by actually varying TZ, which requires a fresh
// process (Node reads TZ once at startup in most engines) — hence the
// child-process spawn below rather than mutating process.env.TZ in-process.
// ─────────────────────────────────────────────────────────────────────────────

const PITCHES_MODULE_PATH = path.join(__dirname, '..', 'electron', 'v2', 'write-models', 'pitches.js');

function _normalizePitchDateUnderTz(tz, raw) {
  const script = `
    require.cache[require.resolve('electron')] = {
      id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
      exports: { app: { getPath: () => require('os').tmpdir() } },
    };
    try {
      require.cache[require.resolve('electron-log')] = {
        id: require.resolve('electron-log'), filename: require.resolve('electron-log'), loaded: true,
        exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
      };
    } catch (_) { /* not installed — fine */ }
    const { _normalizePitchDate } = require(${JSON.stringify(PITCHES_MODULE_PATH)});
    process.stdout.write(JSON.stringify(_normalizePitchDate(${JSON.stringify(raw)})));
  `;
  const out = execFileSync(process.execPath, ['-e', script], {
    env: { ...process.env, TZ: tz },
    encoding: 'utf8',
  });
  return JSON.parse(out);
}

test('W8: "Sep 22, 2025" normalizes to the IDENTICAL 2025-09-22 on hosts west of, at, and east of UTC', () => {
  const hosts = ['America/Chicago', 'UTC', 'Asia/Tokyo'];
  const results = hosts.map((tz) => ({ tz, result: _normalizePitchDateUnderTz(tz, 'Sep 22, 2025') }));
  for (const { tz, result } of results) {
    assert.equal(
      result, '2025-09-22',
      `host TZ=${tz} must normalize "Sep 22, 2025" to 2025-09-22, not a host-shifted day (got ${result})`
    );
  }
});

test('W8: "22 Sep 2025" (day-first, no comma) also normalizes identically across TZs', () => {
  const hosts = ['America/Chicago', 'UTC', 'Asia/Tokyo'];
  const results = hosts.map((tz) => _normalizePitchDateUnderTz(tz, '22 Sep 2025'));
  for (const result of results) {
    assert.equal(result, '2025-09-22', `day-first shape must also be TZ-independent (got ${result})`);
  }
});

test('W8: relative phrases still normalize to null under every TZ (honesty guard survives the rewrite)', () => {
  const hosts = ['America/Chicago', 'UTC', 'Asia/Tokyo'];
  for (const raw of ['a year ago', '4 months ago', 'yesterday', 'just now']) {
    for (const tz of hosts) {
      const result = _normalizePitchDateUnderTz(tz, raw);
      assert.equal(result, null, `"${raw}" under TZ=${tz} must still normalize to null, never a guessed date`);
    }
  }
});

test('W8: a string with no explicit 4-digit year still returns null', () => {
  assert.equal(_normalizePitchDateUnderTz('America/Chicago', 'Sep 22'), null);
  assert.equal(_normalizePitchDateUnderTz('America/Chicago', 'next Tuesday'), null);
});

test('W8: the 1970..2999 year sanity bound is preserved', () => {
  assert.equal(_normalizePitchDateUnderTz('UTC', 'Jan 1, 1969'), null, 'below the floor is rejected');
  assert.equal(_normalizePitchDateUnderTz('UTC', 'Jan 1, 3000'), null, 'above the ceiling is rejected');
  assert.equal(_normalizePitchDateUnderTz('UTC', 'Jan 1, 1970'), '1970-01-01', 'the floor itself is accepted');
});

// ─────────────────────────────────────────────────────────────────────────────
// ST-20: recordPitchStatusEvent dedupes instead of throwing on the expression
// UNIQUE index (migration 031's idx_pitch_status_events_logical_unique)
// ─────────────────────────────────────────────────────────────────────────────

test('ST-20: two logically-identical events at the SAME occurred_at instant dedupe instead of throwing', () => {
  freshDb();
  upsertAccount({ id: 'acc-st20-a', name: 'Artist' });
  const db = getDb();

  // Force an exact collision on the full 8-column expression key, including
  // occurred_at, by inserting the first event directly (bypassing the
  // randomized new Date().toISOString() the write model would otherwise use)
  // and then driving recordPitchStatusEvent's real INSERT against that same
  // occurred_at via a monkeypatched Date — the important thing under test is
  // that a genuine UNIQUE violation on this INSERT is caught, not thrown.
  const fixedNow = '2026-01-01T00:00:00.000Z';
  const RealDate = Date;
  class FixedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) return new RealDate(fixedNow);
      return new RealDate(...args);
    }
    static now() { return new RealDate(fixedNow).getTime(); }
  }
  global.Date = FixedDate;
  let first, second;
  try {
    first = recordPitchStatusEvent({
      accountId: 'acc-st20-a', platformKey: 'groover',
      trackTitle: 'T', playlistName: 'P', curatorName: 'C',
      oldStatus: null, newStatus: 'accepted',
    });
    // Identical logical event (same account/platform/track/playlist/curator/
    // old_status/new_status) at the identical occurred_at instant.
    second = recordPitchStatusEvent({
      accountId: 'acc-st20-a', platformKey: 'groover',
      trackTitle: 'T', playlistName: 'P', curatorName: 'C',
      oldStatus: null, newStatus: 'accepted',
    });
  } finally {
    global.Date = RealDate;
  }

  assert.ok(first && first.ok, 'first insert succeeds');
  assert.ok(second && second.ok, 'the duplicate does NOT throw — recordPitchStatusEvent must not crash the caller\'s transaction');
  assert.equal(second.deduped, true, 'the duplicate is reported as deduped, not a fresh id');

  const rows = db.prepare('SELECT * FROM pitch_status_events WHERE account_id=?').all('acc-st20-a');
  assert.equal(rows.length, 1, 'only ONE event row exists — the collision was absorbed, not duplicated');
});

test('ST-20: two DIFFERENT events (different new_status) at the same instant both land as separate rows', () => {
  freshDb();
  upsertAccount({ id: 'acc-st20-b', name: 'Artist' });
  const db = getDb();

  const fixedNow = '2026-01-01T00:00:00.000Z';
  const RealDate = Date;
  class FixedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) return new RealDate(fixedNow);
      return new RealDate(...args);
    }
    static now() { return new RealDate(fixedNow).getTime(); }
  }
  global.Date = FixedDate;
  let r1, r2;
  try {
    r1 = recordPitchStatusEvent({
      accountId: 'acc-st20-b', platformKey: 'groover',
      trackTitle: 'T', playlistName: 'P', curatorName: 'C',
      oldStatus: null, newStatus: 'accepted',
    });
    r2 = recordPitchStatusEvent({
      accountId: 'acc-st20-b', platformKey: 'groover',
      trackTitle: 'T', playlistName: 'P', curatorName: 'C',
      oldStatus: null, newStatus: 'rejected', // genuinely different event
    });
  } finally {
    global.Date = RealDate;
  }

  assert.ok(r1.ok && r2.ok, 'both succeed');
  assert.notEqual(r2.deduped, true, 'a genuinely different event is never deduped');
  const rows = db.prepare('SELECT * FROM pitch_status_events WHERE account_id=?').all('acc-st20-b');
  assert.equal(rows.length, 2, 'two distinct events land as two rows');
});
