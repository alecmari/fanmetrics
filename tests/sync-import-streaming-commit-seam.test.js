'use strict';

// IMP-13 / IMP-14 / IMP-16 (1.0.2 register, Tier-1 "streaming-commit seam")
// — electron/sync-import/index.js's streaming branch of commitSyncImport.
//
// IMP-13: the streaming branch's upsertDailySnapshot call never supplied the
// SOCIAL columns (following, total_posts, engagement_rate, avg_likes,
// avg_comments, avg_views, recent_posts_sampled). daily_snapshots' ON
// CONFLICT DO UPDATE sets those columns unconditionally from `excluded.*`, so
// a streaming commit landing on the same day as a social scrape silently
// nulled out everything the social scrape had written. Fixed by reading the
// existing row's social columns first and threading them straight through
// (a no-op on those columns) instead of leaving them absent/null.
//
// IMP-14 (revised, W7): the ledger row and the fileHash dedup key answer two
// different questions. A release that fails to upsert (upsertRelease
// returning null/not ok) lands in errors[], but other writes in the SAME
// commit (e.g. the account-level daily snapshot, which runs before the
// release loop) can still land — that is a PARTIAL commit, not a no-op, and
// stream_imports.error_count exists specifically to record it. The original
// fix for the retry hazard skipped writing the ledger row entirely whenever
// errors.length > 0, which also erased provenance for the rows that DID
// land. The corrected fix keeps the ledger row on every commit (clean or
// partial) but only carries the real fileHash — the dedup key
// findStreamImportByHash matches on at the top of commitSyncImport — when
// errors.length === 0; a partial commit's row gets file_hash = NULL, which
// the partial UNIQUE index (`WHERE file_hash IS NOT NULL`, migration 038)
// never matches, so re-sending the identical payload after a partial import
// still re-runs every write instead of short-circuiting to
// alreadyImported:true.
//
// IMP-16: scraped_at was stamped with the SAME bare YYYY-MM-DD value as
// snapshot_date (the capture's data-through date), not the actual run
// instant — every streaming snapshot row looked stale-by-construction. Fixed
// to stamp scraped_at with new Date().toISOString() at commit time, matching
// the social-scraper mirror's convention (snapshots-mirror.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-import-streaming-commit-seam-'));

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
const { upsertDailySnapshot } = require('../electron/v2/write-models/snapshots');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import');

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
// IMP-13: streaming commit must never null out an existing social snapshot
// ─────────────────────────────────────────────────────────────────────────────

test('IMP-13: a streaming commit on the same day as an existing social snapshot preserves the social columns', () => {
  freshDb();
  upsertAccount({ id: 'acc-imp13', name: 'Artist' });

  // Simulate the social scraper's mirror having already written today's row
  // (electron/v2/ingest/snapshots-mirror.js's shape) with real social values.
  upsertDailySnapshot({
    accountId: 'acc-imp13',
    platformKey: 'spotify',
    basePlatform: 'spotify',
    snapshotDate: '2026-06-08',
    scrapedAt: '2026-06-08T09:00:00.000Z',
    snapshot: {
      following: 12,
      total_posts: 340,
      engagement_rate: 4.2,
      avg_likes: 88,
      avg_comments: 3,
      avg_views: 900,
      recent_posts_sampled: 12,
    },
  });

  const before = getDb().prepare(
    'SELECT * FROM daily_snapshots WHERE account_id=? AND platform_key=?'
  ).get('acc-imp13', 'spotify');
  assert.equal(before.following, 12, 'sanity: social row landed pre-streaming');

  // Now a streaming (monthly-listeners) capture commits for the SAME day —
  // this payload carries no social fields at all.
  const streamingPayload = {
    platform: 'spotify', kind: 'streaming', capturedAt: '2026-06-08',
    account: { followers: 2030, monthlyListeners: 2803 },
    releases: [{ title: 'September', allTimeStreams: 100 }],
  };
  const prev = buildSyncPreview('acc-imp13', streamingPayload);
  assert.ok(prev.ok && prev.token, 'preview ok');
  const res = commitSyncImport('acc-imp13', prev.token);
  assert.ok(res.ok, 'commit ok');

  const after = getDb().prepare(
    'SELECT * FROM daily_snapshots WHERE account_id=? AND platform_key=?'
  ).get('acc-imp13', 'spotify');
  assert.equal(after.monthly_listeners, 2803, 'streaming data landed');
  assert.equal(after.following, 12, 'social column "following" survived the streaming commit');
  assert.equal(after.total_posts, 340, 'social column "total_posts" survived');
  assert.equal(after.engagement_rate, 4.2, 'social column "engagement_rate" survived');
  assert.equal(after.avg_likes, 88, 'social column "avg_likes" survived');
  assert.equal(after.avg_comments, 3, 'social column "avg_comments" survived');
  assert.equal(after.avg_views, 900, 'social column "avg_views" survived');
  assert.equal(after.recent_posts_sampled, 12, 'social column "recent_posts_sampled" survived');
});

test('IMP-13: a streaming commit with no prior row for the day still lands cleanly (fresh row, no crash)', () => {
  freshDb();
  upsertAccount({ id: 'acc-imp13-b', name: 'Artist' });
  const streamingPayload = {
    platform: 'spotify', kind: 'streaming', capturedAt: '2026-06-09',
    account: { followers: 500, monthlyListeners: 900 },
    releases: [{ title: 'Track', allTimeStreams: 10 }],
  };
  const res = commitSyncImport('acc-imp13-b', buildSyncPreview('acc-imp13-b', streamingPayload).token);
  assert.ok(res.ok, 'commit ok on a fresh day with no prior social row');
  const row = getDb().prepare(
    'SELECT * FROM daily_snapshots WHERE account_id=? AND platform_key=?'
  ).get('acc-imp13-b', 'spotify');
  assert.equal(row.monthly_listeners, 900);
  assert.equal(row.following, null, 'no prior social row to preserve — honestly null, not fabricated');
});

// ─────────────────────────────────────────────────────────────────────────────
// IMP-16: scraped_at is the real run instant, not the bare data-through date
// ─────────────────────────────────────────────────────────────────────────────

test('IMP-16: daily_snapshots.scraped_at is a full timestamp distinct from the bare snapshot_date', () => {
  freshDb();
  upsertAccount({ id: 'acc-imp16', name: 'Artist' });
  const streamingPayload = {
    platform: 'spotify', kind: 'streaming', capturedAt: '2026-06-08',
    account: { followers: 2030, monthlyListeners: 2803 },
    releases: [{ title: 'September', allTimeStreams: 100 }],
  };
  const before = Date.now();
  commitSyncImport('acc-imp16', buildSyncPreview('acc-imp16', streamingPayload).token);
  const after = Date.now();

  const row = getDb().prepare(
    'SELECT * FROM daily_snapshots WHERE account_id=? AND platform_key=?'
  ).get('acc-imp16', 'spotify');
  assert.equal(row.snapshot_date, '2026-06-08', 'snapshot_date stays the data-through date');
  assert.notEqual(row.scraped_at, '2026-06-08', 'scraped_at must never equal the bare data-through date');
  const scrapedMs = new Date(row.scraped_at).getTime();
  assert.ok(Number.isFinite(scrapedMs), 'scraped_at parses as a real timestamp');
  assert.ok(scrapedMs >= before && scrapedMs <= after, 'scraped_at falls within the actual commit run window');
});

// ─────────────────────────────────────────────────────────────────────────────
// IMP-14 (W7): a partial commit still stamps the ledger (provenance for what
// landed) but keeps the payload retryable (no fileHash dedup key stamped).
// ─────────────────────────────────────────────────────────────────────────────

test('W7 LEDGER-ON-PARTIAL: a commit with a failed release upsert still writes a ledger row carrying the real error_count', () => {
  freshDb();
  upsertAccount({ id: 'acc-imp14', name: 'Artist' });

  // A release with an empty title fails upsertRelease's required-field guard
  // (accountId && title), landing in errors[] but not aborting the commit.
  // The account-level daily snapshot write happens BEFORE the release loop
  // and is unconditional, so this payload produces a genuinely committed row
  // (daily_snapshots) alongside at least one error (the failed release) in
  // the same commit — the exact "partial success" shape W7 is about.
  const payload = {
    platform: 'spotify', kind: 'streaming', capturedAt: '2026-06-08',
    account: { followers: 100, monthlyListeners: 200 },
    releases: [{ title: '', allTimeStreams: 5 }],
  };

  const prev1 = buildSyncPreview('acc-imp14', payload);
  assert.ok(prev1.ok && prev1.token, 'preview ok (empty title alone does not block preview)');
  const res1 = commitSyncImport('acc-imp14', prev1.token);
  assert.ok(res1.ok, 'commit still reports ok:true (partial failure, not a hard abort)');
  assert.ok(res1.errors.length > 0, 'the failed release upsert is recorded in errors[]');

  const snapRow = getDb().prepare(
    'SELECT * FROM daily_snapshots WHERE account_id=? AND platform_key=?'
  ).get('acc-imp14', 'spotify');
  assert.ok(snapRow, 'sanity: the daily snapshot row genuinely committed despite the release error');

  const ledgerRows = getDb().prepare('SELECT * FROM stream_imports WHERE account_id=?').all('acc-imp14');
  assert.equal(ledgerRows.length, 1, 'a ledger row IS written on a partial commit — it records that the import happened');
  assert.equal(ledgerRows[0].error_count, res1.errors.length, 'error_count on the ledger row matches the real error count');
  assert.ok(ledgerRows[0].error_count > 0, 'error_count is nonzero, honestly recording the partial import');
  assert.equal(ledgerRows[0].file_hash, null, 'the partial-commit row carries no fileHash — it must not satisfy the dedup lookup');
});

test('W7 STILL-RETRYABLE: after a partial commit, re-sending the byte-identical payload does not short-circuit — it actually re-runs the writes', () => {
  freshDb();
  upsertAccount({ id: 'acc-imp14-retry', name: 'Artist' });

  const payload = {
    platform: 'spotify', kind: 'streaming', capturedAt: '2026-06-08',
    account: { followers: 100, monthlyListeners: 200 },
    releases: [{ title: '', allTimeStreams: 5 }],
  };

  const res1 = commitSyncImport('acc-imp14-retry', buildSyncPreview('acc-imp14-retry', payload).token);
  assert.ok(res1.errors.length > 0, 'sanity: first commit is the partial-failure case');

  // Retrying the EXACT same payload must NOT short-circuit as alreadyImported
  // — the top-of-function findStreamImportByHash gate must miss (the ledger
  // row from the partial commit carries no fileHash to match against).
  const prev2 = buildSyncPreview('acc-imp14-retry', payload);
  assert.ok(prev2.token, 'retry of the identical payload still gets a fresh token, not a hash no-op');
  assert.notEqual(prev2.preview.alreadyImported, true, 'preview does not report alreadyImported for a retried partial payload');

  const res2 = commitSyncImport('acc-imp14-retry', prev2.token);
  assert.notEqual(res2.alreadyImported, true, 'commit does not short-circuit to alreadyImported:true');
  assert.ok(res2.errors.length > 0, 'the retry actually re-runs the writes (and hits the same release failure again)');

  // Every write in the commit is idempotent (ON CONFLICT upserts /
  // COALESCE-guarded replace), so re-running does not duplicate the
  // daily_snapshots row — but it DOES write a second ledger row, because a
  // second partial commit really did happen and deserves its own record.
  const snapCount = getDb().prepare(
    'SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id=? AND platform_key=?'
  ).get('acc-imp14-retry', 'spotify').n;
  assert.equal(snapCount, 1, 'the idempotent snapshot upsert did not duplicate the row on retry');

  const ledgerCount = getDb().prepare(
    'SELECT COUNT(*) AS n FROM stream_imports WHERE account_id=?'
  ).get('acc-imp14-retry').n;
  assert.equal(ledgerCount, 2, 'the retry is a second real partial import and gets its own ledger row');
});

test('IMP-14: a fully successful commit still stamps the ledger and blocks a duplicate re-import', () => {
  freshDb();
  upsertAccount({ id: 'acc-imp14-b', name: 'Artist' });
  const payload = {
    platform: 'spotify', kind: 'streaming', capturedAt: '2026-06-08',
    account: { followers: 100, monthlyListeners: 200 },
    releases: [{ title: 'Real Title', allTimeStreams: 5 }],
  };
  const res1 = commitSyncImport('acc-imp14-b', buildSyncPreview('acc-imp14-b', payload).token);
  assert.ok(res1.ok && res1.errors.length === 0, 'clean commit, no errors');
  assert.equal(
    getDb().prepare('SELECT COUNT(*) AS n FROM stream_imports WHERE account_id=?').get('acc-imp14-b').n,
    1,
    'ledger row written on a clean commit'
  );
  const prev2 = buildSyncPreview('acc-imp14-b', payload);
  assert.equal(prev2.preview.alreadyImported, true, 'identical clean payload is correctly recognized as already imported');
});

// ─────────────────────────────────────────────────────────────────────────────
// W7 addition 1 (BLOCKER): a write model throwing on ONE pitch row must never
// sink the whole commit. upsertPitchSubmission's PL-2 self-heal can throw a
// SQLITE_CONSTRAINT UNIQUE violation when a pre-fix duplicate cluster exists
// (live-shape: groover / 'Middle of Nowhere', 3 rows; submithub / 'Cooler Than
// Me', 2 rows) — the call site at ~536 runs inside the same withTransaction()
// as every other write in this commit, so an uncaught throw there rolled back
// releases, snapshots, and every other already-parsed row along with it.
// pitches.js is being hardened in parallel (self-heal UPDATE -> UPDATE OR
// IGNORE, so THAT specific collision no longer throws) — but that is only one
// defence. The one pinned here is sync-import's own defence-in-depth: a
// per-row try/catch around the upsertPitchSubmission call site, so a write
// model throwing for ANY reason degrades to one skipped row, never a lost
// import. We force a throw via a wrapped copy of the write-model module
// (swapped into require.cache only for the duration of this test) rather than
// relying on pitches.js's own internal failure shape, precisely because this
// defence must hold regardless of what pitches.js does or does not guard.
// ─────────────────────────────────────────────────────────────────────────────

test('W7 addition 1: a poisoned pitch row degrades to one skipped row across three sequential captures — commits always survive, unrelated rows still land, and the interaction with the LEDGER-ON-PARTIAL fix holds', () => {
  freshDb();
  upsertAccount({ id: 'acc-w7-pitch-poison', name: 'Artist' });

  const pitchesPath = require.resolve('../electron/v2/write-models/pitches');
  const syncImportPath = require.resolve('../electron/sync-import');
  const realPitches = require(pitchesPath);
  const savedPitchesEntry = require.cache[pitchesPath];
  const savedSyncImportEntry = require.cache[syncImportPath];

  const POISON_CURATOR = 'PoisonCurator';
  const wrappedPitches = Object.assign({}, realPitches, {
    upsertPitchSubmission(opts) {
      if (opts && opts.curatorName === POISON_CURATOR) {
        // Simulates the live-shape SQLITE_CONSTRAINT UNIQUE throw from the
        // PL-2 self-heal colliding with a pre-existing duplicate cluster.
        throw new Error('SQLITE_CONSTRAINT: UNIQUE constraint failed: pitch_submissions (simulated live-shape duplicate cluster)');
      }
      return realPitches.upsertPitchSubmission(opts);
    },
  });

  let buildSyncPreviewPoisoned, commitSyncImportPoisoned;
  try {
    require.cache[pitchesPath] = { id: pitchesPath, filename: pitchesPath, loaded: true, exports: wrappedPitches };
    delete require.cache[syncImportPath];
    ({ buildSyncPreview: buildSyncPreviewPoisoned, commitSyncImport: commitSyncImportPoisoned } = require(syncImportPath));

    const payload = {
      platform: 'groover', kind: 'pitching', capturedAt: '2026-06-08',
      artistRef: { name: 'Artist' },
      submissions: [
        // The poisoned row — always throws inside the wrapped write model.
        { trackTitle: 'Middle of Nowhere', curatorName: POISON_CURATOR, playlistName: 'Chill Vibes', datePitched: '2026-06-01', status: 'pending' },
        // An unrelated row in the SAME commit — must land regardless.
        { trackTitle: 'Good Track', curatorName: 'GoodCurator', playlistName: 'Indie Mix', datePitched: '2026-06-02', status: 'pending' },
      ],
    };

    for (let i = 1; i <= 3; i++) {
      const prev = buildSyncPreviewPoisoned('acc-w7-pitch-poison', payload);
      assert.ok(prev.ok && prev.token, `capture ${i}: preview ok`);
      const res = commitSyncImportPoisoned('acc-w7-pitch-poison', prev.token);
      assert.ok(res.ok, `capture ${i}: commit SURVIVES the poisoned row (ok:true, not a hard abort)`);
      assert.ok(
        res.errors.some((e) => /Failed to upsert pitch submission/.test(e)),
        `capture ${i}: the poisoned row is recorded as a descriptive error, not silently dropped`
      );

      // Explicit W7 interaction check: a run that skips a poisoned row has
      // errors.length > 0, so — per the LEDGER-ON-PARTIAL fix — it writes its
      // ledger row with the real errorCount and a null file_hash, and stays
      // retryable (the next capture of the identical payload must NOT
      // short-circuit as alreadyImported).
      assert.notEqual(res.alreadyImported, true, `capture ${i}: does not short-circuit as alreadyImported`);
    }

    const ledgerRows = getDb().prepare(
      'SELECT * FROM stream_imports WHERE account_id=? ORDER BY created_at ASC'
    ).all('acc-w7-pitch-poison');
    assert.equal(ledgerRows.length, 3, 'all three partial commits each wrote their own ledger row (never short-circuited)');
    for (const row of ledgerRows) {
      assert.ok(row.error_count > 0, 'each ledger row honestly carries a nonzero error_count');
      assert.equal(row.file_hash, null, 'each partial ledger row carries no fileHash — retry stays possible, as it did across all 3 captures');
    }

    const goodRow = getDb().prepare(
      `SELECT * FROM pitch_submissions WHERE account_id=? AND curator_name=?`
    ).get('acc-w7-pitch-poison', 'GoodCurator');
    assert.ok(goodRow, 'the unrelated, unpoisoned row committed despite the poisoned row in the same batch');

    const submissionCount = getDb().prepare(
      'SELECT COUNT(*) AS n FROM pitch_submissions WHERE account_id=?'
    ).get('acc-w7-pitch-poison').n;
    assert.equal(submissionCount, 1, 'only the unpoisoned row ever landed — the poisoned row never wrote a row, but never took the commit down either');
  } finally {
    if (savedPitchesEntry) require.cache[pitchesPath] = savedPitchesEntry; else delete require.cache[pitchesPath];
    if (savedSyncImportEntry) require.cache[syncImportPath] = savedSyncImportEntry; else delete require.cache[syncImportPath];
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// W7 addition 2 (NOTE): a deduped pitch status event must not inflate the
// user-visible pitchEvents count. recordPitchStatusEvent (pitches.js ~427,
// ST-20) returns { ok:true, id:null, deduped:true } — instead of throwing —
// when its 8-column UNIQUE EXPRESSION index (account_id, platform_key,
// COALESCE(track_title,''), COALESCE(playlist_name,''),
// COALESCE(curator_name,''), COALESCE(old_status,''), new_status,
// occurred_at) collides, meaning the exact same logical event was already
// recorded. That shape is real but only reachable by two calls landing in the
// SAME millisecond — reproducing it via real timing would make this test
// flaky. So, exactly like addition 1's poisoned-write-model technique, we
// swap in a wrapped copy of the write-model module for the duration of this
// test: one submission's status flip goes through the REAL
// recordPitchStatusEvent (a genuinely new event), the other is forced to
// return the ST-20 deduped shape (an already-recorded event) — pinning
// sync-import's OWN counting logic (index.js ~566-576) rather than pitches.js's
// collision timing.
// ─────────────────────────────────────────────────────────────────────────────

test('W7 addition 2: a deduped pitch status event is excluded from the reported pitchEvents count', () => {
  freshDb();
  upsertAccount({ id: 'acc-w7-dedup', name: 'Artist' });

  // Seed both pitches as 'pending' so this sync's arrival as accepted/rejected
  // is a genuine transition for each (avoids the first-sync-suppression rule).
  const { upsertPitchSubmission: seedUpsert } = require('../electron/v2/write-models/pitches');
  seedUpsert({
    accountId: 'acc-w7-dedup', platformKey: 'submithub', status: 'pending',
    trackTitle: 'Marlow', curatorName: 'Advent',
    playlistName: 'Chilled Pop Songs', datePitched: '2026-06-01',
  });
  seedUpsert({
    accountId: 'acc-w7-dedup', platformKey: 'submithub', status: 'pending',
    trackTitle: 'Bloom', curatorName: 'VibeCurator',
    playlistName: 'Indie Mix', datePitched: '2026-06-02',
  });

  const pitchesPath = require.resolve('../electron/v2/write-models/pitches');
  const syncImportPath = require.resolve('../electron/sync-import');
  const realPitches = require(pitchesPath);
  const savedPitchesEntry = require.cache[pitchesPath];
  const savedSyncImportEntry = require.cache[syncImportPath];

  const DEDUPE_TRACK = 'Bloom'; // this row's status-event call is forced deduped
  const wrappedPitches = Object.assign({}, realPitches, {
    recordPitchStatusEvent(opts) {
      if (opts && opts.trackTitle === DEDUPE_TRACK) {
        // Simulates the real ST-20 UNIQUE-index collision shape without
        // depending on millisecond-timing luck.
        return { ok: true, id: null, deduped: true };
      }
      return realPitches.recordPitchStatusEvent(opts);
    },
  });

  let buildSyncPreviewDedup, commitSyncImportDedup;
  try {
    require.cache[pitchesPath] = { id: pitchesPath, filename: pitchesPath, loaded: true, exports: wrappedPitches };
    delete require.cache[syncImportPath];
    ({ buildSyncPreview: buildSyncPreviewDedup, commitSyncImport: commitSyncImportDedup } = require(syncImportPath));

    const payload = {
      platform: 'submithub', kind: 'pitching', capturedAt: '2026-06-11T10:00:00Z',
      artistRef: { name: 'Artist' },
      submissions: [
        // Genuinely new event: real recordPitchStatusEvent call, real insert.
        {
          trackTitle: 'Marlow', curatorName: 'Advent', playlistName: 'Chilled Pop Songs',
          datePitched: '2026-06-01', status: 'accepted', feedback: 'Love this track!',
        },
        // Already-recorded event: forced to the ST-20 deduped shape.
        {
          trackTitle: 'Bloom', curatorName: 'VibeCurator', playlistName: 'Indie Mix',
          datePitched: '2026-06-02', status: 'rejected',
        },
      ],
    };

    const res = commitSyncImportDedup('acc-w7-dedup', buildSyncPreviewDedup('acc-w7-dedup', payload).token);
    assert.ok(res.ok, 'commit ok');
    assert.equal(res.detail.pitchEvents, 1, 'pitchEvents counts only the genuinely-new event, not the deduped one');
    assert.equal(res.detail.pitchEventsDeduped, 1, 'the deduped hit is tallied separately, not silently dropped');

    const eventRow = getDb().prepare(
      'SELECT * FROM pitch_status_events WHERE account_id=? AND track_title=?'
    ).get('acc-w7-dedup', 'Marlow');
    assert.ok(eventRow, 'the genuinely-new event actually landed in the database');

    const dedupedEventRow = getDb().prepare(
      'SELECT * FROM pitch_status_events WHERE account_id=? AND track_title=?'
    ).get('acc-w7-dedup', 'Bloom');
    assert.equal(dedupedEventRow, undefined, 'the deduped event correctly wrote nothing new — it was already on record');
  } finally {
    if (savedPitchesEntry) require.cache[pitchesPath] = savedPitchesEntry; else delete require.cache[pitchesPath];
    if (savedSyncImportEntry) require.cache[syncImportPath] = savedSyncImportEntry; else delete require.cache[syncImportPath];
  }
});
