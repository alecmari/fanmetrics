'use strict';

// ---------------------------------------------------------------------------
// OS-P5 (A) — THE TWO-INSTANCE EXIT-TEST MATRIX, IN PROCESS.
//
// The Stage-2 exit tests are stated as things TWO MACHINES must do to one
// another through the cloud. This file runs that same shape on one machine, in
// one process, so the semantics are pinned by a deterministic test rather than
// only by a live rehearsal that needs a network, a staging project and a person
// watching it.
//
//   ONE cloud   an in-memory PGlite carrying the REAL platform migration bytes
//               0001..0005 (tests/helpers/pglite-replay.js). Every push is the
//               REAL `public.push_ingest_batch` RPC executed under an
//               impersonated `authenticated` session; every pull is the REAL
//               `public.observations` SELECT under the same RLS.
//   TWO devices  two REAL migrated node:sqlite databases. "Device A" is the §D
//               designated admin writer; "device B" is pull-only.
//
// Everything between them is the app's own code: the observations write model,
// the outbox, push-transport, receipts, pull-transport, and the real
// subject-resolver derivation. NOTHING about the sync semantics is modelled
// here — the only things this file supplies are the two network seams the
// transports document as injected (`callRpc`, `callPull`), and they are backed
// by the actual database rather than by a script.
//
// ---------------------------------------------------------------------------
// WHAT THIS FILE CANNOT PROVE — stated once, plainly.
// ---------------------------------------------------------------------------
//
//   * PGlite is SINGLE-CONNECTION. Every replay proven here is a SEQUENTIAL
//     replay, which is exactly the committed-but-response-lost case §2.5 item 4
//     names. The CONCURRENT race (two sessions applying one op_id at the same
//     instant) is not reachable and is not claimed. Same bound
//     tests/platform-migration-0005.test.js already records.
//   * `auth.users`, `auth.uid()` and the anon/authenticated/service_role roles
//     are FIXTURE STUBS, and a GUC is not a JWT. `app.install_id` is ASSERTED
//     at device granularity, not proven. Same caveats, unchanged.
//   * TWO PROCESSES ARE NOT TWO MACHINES. Both device databases live in one
//     Node process here. What this file pins is the DATA semantics of two
//     independent stores converging through one cloud; the live half of OS-P5
//     (scripts/two-instance/) is what exercises real sockets, real GoTrue
//     tokens and real staging.
//
// ---------------------------------------------------------------------------
// SCOPE RULING, QUOTED WHERE IT BITES: DELETES NEVER SYNC.
// ---------------------------------------------------------------------------
//
// The generic Stage-2 exit test "supersession everywhere, never resurrects" is
// usually stated over tombstones. For the scraper-observations scope it is NOT,
// and the reason is structural rather than a matter of taste:
//
//   * `observations` is INSERT-ONLY PLUS SUPERSESSION. Migration 042 carries no
//     `deleted_at` and the write model has no delete path.
//   * `electron/v2/sync/never-publish.js` permits exactly ONE table to enqueue:
//     `observations`. `subject_tombstones` is not on the allowlist, so it can
//     never enqueue, never push, and never come back. Deletes and tombstones
//     are NEVER_SYNC by scope ruling.
//   * The cloud agrees from its own side: `pull-transport.js#buildLocalDraft`
//     refuses a soft-deleted cloud row outright (`E_PULL_DELETE_UNSUPPORTED`)
//     rather than inventing a local expression for it.
//
// So the tombstone analogue for this scope is SUPERSESSION, and that is what
// test 3 below proves: a superseded row never becomes live again on either
// device or in the cloud, no matter how many times the pushes and pulls replay.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const { acceptObservation } = require('../electron/v2/write-models/observations');
const { drainOutbox } = require('../electron/v2/sync/push-transport');
const {
  QUARANTINE_REASONS,
  listQuarantine,
  pullObservations,
  readCursor,
} = require('../electron/v2/sync/pull-transport');
const { makeSubjectResolver } = require('../electron/v2/sync/subject-resolver');
const { PULL_ROW_COLUMNS, isLiveCallFault } = require('../electron/v2/sync/live-callers');
const { deriveDedupKey, derivePeriodBucket } = require('../src/shared/dedup-key');
const { deriveIdentity } = require('../src/shared/identity-census');
const { bootSupabaseLikeDatabase } = require('./helpers/pglite-replay.js');

// ---------------------------------------------------------------------------
// The cloud
// ---------------------------------------------------------------------------

const MIGRATION_0001 = '0001_team_platform_foundation.sql';
const MIGRATION_0002 = '0002_tenant_integrity_invitations.sql';
const MIGRATION_0003 = '0003_grants_policies_role_enforcement.sql';
const MIGRATION_0004 = '0004_sync_envelope_observations.sql';
const MIGRATION_0005 = '0005_ingest_receipts_push.sql';
const STREAM = [MIGRATION_0001, MIGRATION_0002, MIGRATION_0003, MIGRATION_0004, MIGRATION_0005];

const uuid = (suffix) => `00000000-0000-4000-8000-${suffix.padStart(12, '0')}`;

const ORG_A = uuid('0000a1');
const ORG_B = uuid('0000b1');

// ONE user, TWO devices — the real two-Mac shape: the same person signs in on
// both machines, and only one of them is designated the §D evidence writer.
const USER_A = uuid('0000a2');
const OWNER_B = uuid('0000b2');

const DEVICE_A = uuid('000dd01'); // evidence_writer_at stamped => admin writer
const DEVICE_B = uuid('000dd02'); // unstamped => pull-only
const DEVICE_ORG_B = uuid('000dd03');

const INSTALL_A = uuid('000ee01');
const INSTALL_B = uuid('000ee02');
const INSTALL_ORG_B = uuid('000ee03');

const SEED_SQL = `
INSERT INTO auth.users (id) VALUES ('${USER_A}'), ('${OWNER_B}');

INSERT INTO public.orgs (id, name, owner_user_id) VALUES
  ('${ORG_A}', 'Green Door Artists', '${USER_A}'),
  ('${ORG_B}', 'Some Other Tenant', '${OWNER_B}');

INSERT INTO public.licenses (org_id, seats_total, devices_per_user) VALUES
  ('${ORG_A}', 10, 4),
  ('${ORG_B}', 10, 4);

INSERT INTO public.org_members (org_id, user_id, role, status, revoked_at) VALUES
  ('${ORG_A}', '${USER_A}', 'owner', 'active', NULL),
  ('${ORG_B}', '${OWNER_B}', 'owner', 'active', NULL);

INSERT INTO public.license_seats (org_id, user_id) VALUES
  ('${ORG_A}', '${USER_A}'),
  ('${ORG_B}', '${OWNER_B}');

INSERT INTO public.devices
  (id, org_id, user_id, install_id, device_label, revoked_at, evidence_writer_at) VALUES
  ('${DEVICE_A}', '${ORG_A}', '${USER_A}', '${INSTALL_A}', 'mac-a-admin-writer', NULL, now()),
  ('${DEVICE_B}', '${ORG_A}', '${USER_A}', '${INSTALL_B}', 'mac-b-pull-only', NULL, NULL),
  ('${DEVICE_ORG_B}', '${ORG_B}', '${OWNER_B}', '${INSTALL_ORG_B}', 'other-tenant', NULL, now());
`;

async function freshCloud() {
  const cloud = await bootSupabaseLikeDatabase(STREAM, { grantsAfter: MIGRATION_0002 });
  await cloud.exec(SEED_SQL);
  return cloud;
}

/**
 * PostgREST's status mapping, in the one dimension this file needs it. A
 * `RAISE ... USING ERRCODE = 'insufficient_privilege'` surfaces to the client
 * as HTTP 403; anything else the RPC raises surfaces as 400. This is a MODEL of
 * the wire, stated so the fault codes the transport sees here are the ones it
 * would see live rather than an invented shape.
 */
function _httpStatusFor(error) {
  return error && error.code === '42501' ? 403 : 400;
}

/**
 * A `callRpc` with the EXACT contract `live-callers.js#makeCallRpc` publishes:
 * resolve to the cloud's own envelope on success, and resolve to a plain-data
 * FAULT (never throw) when the call did not produce one. The push transport's
 * behaviour on a fault is then the real one — every operation of the batch
 * fails retryably — rather than something this file arranged.
 */
function makeCloudRpc(cloud, session) {
  const calls = [];
  const faults = [];
  const callRpc = async function callRpc(request) {
    calls.push(request);
    await cloud.exec('BEGIN');
    try {
      await cloud.query('SELECT set_config($1, $2, true)', [
        'request.jwt.claims',
        JSON.stringify({ sub: session.userId }),
      ]);
      await cloud.query('SET LOCAL ROLE authenticated');
      const answer = await cloud.query(
        'SELECT public.push_ingest_batch($1, $2, $3, $4) AS out',
        [
          request.orgId,
          request.installId,
          request.schemaVersion,
          JSON.stringify(request.operations),
        ],
      );
      await cloud.exec('COMMIT');
      return answer.rows[0].out;
    } catch (error) {
      await cloud.exec('ROLLBACK');
      const fault = Object.freeze({
        ok: false,
        liveCallFault: true,
        code: 'E_LIVE_HTTP_STATUS',
        status: _httpStatusFor(error),
        message: `the push RPC answered HTTP ${_httpStatusFor(error)}: ${String(error && error.message)}`,
      });
      faults.push(fault);
      return fault;
    }
  };
  return { callRpc, calls, faults };
}

/**
 * Turn one PGlite row into the shape a client actually receives.
 *
 * PostgREST answers JSON, so the client sees ISO-8601 strings for timestamps
 * and never a `Date`, and `bigint` columns arrive as JSON numbers or decimal
 * strings. Serializing through JSON here is what makes the rows this file hands
 * the pull transport the same KIND of value the live caller hands it — a driver
 * artefact leaking through would prove the transport works on values it never
 * actually sees.
 *
 * The projection is `live-callers.js`'s OWN column list, imported rather than
 * copied, so a column the cloud stops sending shows up here exactly as it would
 * show up in production.
 */
function toWireRow(row) {
  const projected = {};
  for (const column of PULL_ROW_COLUMNS) {
    if (Object.prototype.hasOwnProperty.call(row, column)) projected[column] = row[column];
  }
  return JSON.parse(
    JSON.stringify(projected, (key, value) => (typeof value === 'bigint' ? String(value) : value)),
  );
}

/**
 * A `callPull` with the contract `live-callers.js#makeCallPull` publishes:
 * rows above `lastSeenRev`, for this org, ascending by `server_rev`, read as an
 * impersonated `authenticated` session so RLS is the REAL filter.
 *
 * `withOrgFilter: false` drops the client-side `org_id=eq.` predicate. That
 * filter is documented as an assertion, not the security boundary — dropping it
 * is how test 5 proves the boundary is really RLS.
 */
function makeCloudPull(cloud, session, options = {}) {
  const withOrgFilter = options.withOrgFilter !== false;
  const calls = [];
  const callPull = async function callPull(request) {
    calls.push(request);
    await cloud.exec('BEGIN');
    try {
      await cloud.query('SELECT set_config($1, $2, true)', [
        'request.jwt.claims',
        JSON.stringify({ sub: session.userId }),
      ]);
      await cloud.query('SELECT set_config($1, $2, true)', ['app.install_id', session.installId]);
      await cloud.query('SET LOCAL ROLE authenticated');
      const params = [request.lastSeenRev, request.limit];
      let sql =
        'SELECT * FROM public.observations WHERE server_rev > $1';
      if (withOrgFilter) {
        params.push(request.orgId);
        sql += ` AND org_id = $${params.length}`;
      }
      sql += ' ORDER BY server_rev ASC LIMIT $2';
      const answer = await cloud.query(sql, params);
      return answer.rows.map(toWireRow);
    } finally {
      // A SELECT needs no commit, and rolling back guarantees a read path can
      // never leave state behind — the same discipline `withRequest` applies.
      await cloud.exec('ROLLBACK');
    }
  };
  return { callPull, calls };
}

async function cloudCounts(cloud, orgId = ORG_A) {
  const answer = await cloud.query(
    `SELECT
       (SELECT count(*)::int FROM public.observations WHERE org_id = $1) AS observations,
       (SELECT count(*)::int FROM public.observations WHERE org_id = $1 AND superseded_by IS NULL) AS live,
       (SELECT count(*)::int FROM public.ingest_receipts WHERE org_id = $1) AS receipts,
       (SELECT coalesce(max(server_rev), 0)::int FROM public.observations WHERE org_id = $1) AS max_rev`,
    [orgId],
  );
  return answer.rows[0];
}

async function cloudLiveSyncIds(cloud, orgId = ORG_A) {
  const answer = await cloud.query(
    'SELECT sync_id FROM public.observations WHERE org_id = $1 AND superseded_by IS NULL ORDER BY server_rev ASC',
    [orgId],
  );
  return answer.rows.map((row) => row.sync_id);
}

// ---------------------------------------------------------------------------
// The devices
// ---------------------------------------------------------------------------

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'two-instance-'));
let dbCounter = 0;

function freshDevice() {
  dbCounter += 1;
  const db = new DatabaseSync(path.join(TEST_BASE, `device-${dbCounter}.sqlite`));
  applyPragmas(db);
  runMigrations(db);
  return db;
}

process.on('exit', () => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

const RECV_A = '2026-08-05T10:00:00Z';
const RECV_B = '2026-08-05T10:00:30Z';
const CAPTURED_AT = '2026-08-03T12:00:00Z';
const CAPTURED_LATER = '2026-08-03T18:00:00Z';
const PERIOD_BUCKET = derivePeriodBucket(CAPTURED_AT);

// The SAME real-world account, held under DIFFERENT device-local ids and
// DIFFERENT platform slots on the two machines. That asymmetry is the point:
// `subject_id` and `platform_key` are device-local by nature (0005 drops them
// on the way up), so B can only land A's row by re-deriving identity from
// `subject_ref` against its OWN accounts.
const ACCOUNT_A = 'acct-on-mac-a-0001';
const ACCOUNT_B = 'acct-on-mac-b-0002';
const SLOT_A = 'instagram_2';
const SLOT_B = 'instagram_5';
const HANDLE = 'greendoor';

const SUBJECT_REF = deriveIdentity(ACCOUNT_A, null, SLOT_A, { username: HANDLE }).subject_ref;

function seedAccounts(db, accountId, platformKey) {
  db.prepare('INSERT INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 0, ?, ?)')
    .run(accountId, 'Green Door', RECV_A, RECV_A);
  db.prepare(
    'INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, username, created_at, updated_at) '
    + 'VALUES (?, ?, ?, 1, ?, ?, ?)',
  ).run(accountId, platformKey, 'instagram', HANDLE, RECV_A, RECV_A);
}

const DEDUP_CELL = deriveDedupKey({
  subject_kind: 'platform_account',
  subject_ref: SUBJECT_REF,
  metric: 'followers',
  period_kind: 'day',
  period_bucket: PERIOD_BUCKET,
  collector_id: 'ig-dom',
});

/** A scraper-origin observation, in the shape a collector hands the write model. */
function scraperDraft(over = {}) {
  return {
    dedup_key: DEDUP_CELL,
    subject_type: 'platform_account',
    subject_id: ACCOUNT_A,
    subject_ref: SUBJECT_REF,
    platform_key: SLOT_A,
    metric_key: 'followers',
    org_id: ORG_A,
    period_kind: 'day',
    period_bucket: PERIOD_BUCKET,
    value: 12345,
    value_kind: 'count',
    captured_at: CAPTURED_AT,
    collector_kind: 'dom_scrape',
    collector_id: 'ig-dom',
    quality_kind: 'rounded',
    source_row_ref: 'scrape:profile',
    ...over,
  };
}

/** The passing §D admin-writer preflight for device A. */
function preflightA() {
  return {
    settings: { teamSyncEnabled: false, teamAutoSyncEnabled: false },
    deviceId: DEVICE_A,
    adminWriterDeviceId: DEVICE_A,
  };
}

function drainA(deviceA, callRpc, over = {}) {
  return drainOutbox(deviceA, {
    callRpc,
    orgId: ORG_A,
    installId: INSTALL_A,
    now: RECV_A,
    maxBatches: 5,
    preflight: preflightA(),
    ...over,
  });
}

// ---------------------------------------------------------------------------
// THE RESOLVER SEAM — WHICH IMPLEMENTATION THIS FILE USES, AND WHY.
//
// `pull-transport.js` calls `resolveSubject(row)` with its OWN camelCase row
// SNAPSHOT (`subjectRef`), while `subject-resolver.js`'s production resolver
// reads the snake_case cloud shape (`subject_ref`). The two never met before
// this file, because each suite exercises its own side of the seam with its own
// shape — see the FINDING test at the bottom, which pins the consequence.
//
// So the REAL derivation is used here, unchanged, behind a one-line key bridge.
// Nothing about identity is faked: `deriveIdentity` runs over device B's real
// `account_platforms` rows and B's answer is B's own `(subject_id,
// platform_key)`, which is exactly what the seam exists to produce. What the
// bridge supplies is the ARGUMENT SHAPE the two modules disagree about, and
// nothing else.
// ---------------------------------------------------------------------------
function bridgedResolver(db) {
  const resolve = makeSubjectResolver({ db });
  return (snapshot) => resolve({
    subject_ref: snapshot && snapshot.subjectRef,
    subject_kind: snapshot && snapshot.subjectType,
  });
}

function pullTo(db, callPull, over = {}) {
  return pullObservations(db, {
    callPull,
    orgId: ORG_A,
    now: RECV_B,
    maxBatches: 5,
    resolveSubject: bridgedResolver(db),
    ...over,
  });
}

function localRows(db) {
  return db.prepare('SELECT * FROM observations ORDER BY capture_seq ASC').all();
}

function localLive(db) {
  return db.prepare('SELECT * FROM observations WHERE superseded_by IS NULL').all();
}

function outboxCount(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get().n;
}

function outboxStatuses(db) {
  return db.prepare('SELECT status FROM sync_outbox ORDER BY seq ASC').all().map((row) => row.status);
}

/** Stand up a cloud plus both devices, with A holding one accepted observation. */
async function standUp(options = {}) {
  const cloud = await freshCloud();
  const deviceA = freshDevice();
  const deviceB = freshDevice();
  seedAccounts(deviceA, ACCOUNT_A, SLOT_A);
  seedAccounts(deviceB, ACCOUNT_B, SLOT_B);
  const accepted = options.seed === false
    ? null
    : acceptObservation(scraperDraft(options.draft), { db: deviceA, receivedAt: RECV_A });
  return { cloud, deviceA, deviceB, accepted };
}

function tearDown({ cloud, deviceA, deviceB }) {
  deviceA.close();
  deviceB.close();
  return cloud.close();
}

// ===========================================================================
// 1. "A writes, B sees"
// ===========================================================================

test('exit test: A writes -> B sees (the cloud sync_id is ADOPTED, value and provenance intact)', async () => {
  const bench = await standUp();
  const { cloud, deviceA, deviceB, accepted } = bench;

  const push = makeCloudRpc(cloud, { userId: USER_A, installId: INSTALL_A });
  const drained = await drainA(deviceA, push.callRpc);

  assert.equal(drained.sent, 1, 'A published exactly its one scraper observation');
  assert.equal(drained.acked, 1);
  assert.equal(drained.deadLettered, 0);
  assert.equal(drained.receipted, 1, 'and recorded the local receipt that suppresses its own echo');

  const afterPush = await cloudCounts(cloud);
  assert.equal(afterPush.observations, 1);
  assert.equal(afterPush.live, 1);
  assert.equal(afterPush.receipts, 1);

  const pull = makeCloudPull(cloud, { userId: USER_A, installId: INSTALL_B });
  const pulled = await pullTo(deviceB, pull.callPull);

  assert.equal(pulled.received, 1);
  assert.equal(pulled.applied, 1, 'B applied A row');
  assert.equal(pulled.quarantined, 0, `nothing was refused: ${JSON.stringify(listQuarantine(deviceB, { orgId: ORG_A }))}`);

  const [rowB] = localRows(deviceB);
  assert.equal(rowB.id, accepted.observation_id, 'D2 ADOPTION: B stored the row under the CLOUD sync_id, not a fresh local one');
  assert.equal(rowB.value, 12345, 'the value crossed intact');
  assert.equal(rowB.dedup_key, DEDUP_CELL, 'and so did the natural key');
  assert.equal(rowB.collector_kind, 'dom_scrape');
  assert.equal(rowB.collector_id, 'ig-dom');
  assert.equal(rowB.quality_kind, 'rounded', 'provenance is carried, never re-derived');
  // THE SAME INSTANT, NOT THE SAME BYTES. `captured_at` is a `timestamptz` that
  // came back over a JSON wire, so B holds the serializer's rendering of it
  // ('...T12:00:00.000Z') rather than A's input string. The instant is what the
  // column means, and it is preserved exactly; asserting on the spelling would
  // pin an artefact of the driver instead of the fact.
  assert.equal(Date.parse(rowB.captured_at), Date.parse(CAPTURED_AT), 'captured_at is the same INSTANT');
  assert.equal(rowB.received_at, RECV_B, 'D4: received_at is the RECEIVER clock, so B stamps its own');
  assert.equal(rowB.subject_id, ACCOUNT_B, 'B resolved the subject to ITS OWN account id');
  assert.equal(rowB.platform_key, SLOT_B, 'and to ITS OWN platform slot — device-local identity is never smuggled');
  assert.equal(rowB.superseded_by, null, 'and it is the live cell on B');

  assert.equal(outboxCount(deviceB), 0, 'contract rule 9: a pulled row NEVER produces an outbox operation');
  assert.equal(readCursor(deviceB, { orgId: ORG_A }), afterPush.max_rev, 'B cursor sits at the revision it consumed');

  await tearDown(bench);
});

// ===========================================================================
// 2. "Replay changes nothing" — INCLUDING a lost response
// ===========================================================================

test('exit test: replay changes nothing, INCLUDING a response lost after the cloud committed', async () => {
  const bench = await standUp();
  const { cloud, deviceA, deviceB } = bench;

  // ---- The lost response. The RPC really runs and really COMMITS; the answer
  // never reaches the client. That is §2.5 item 4's exact window, and the
  // reserved rows are left `in_flight` with an UNKNOWN outcome.
  const push = makeCloudRpc(cloud, { userId: USER_A, installId: INSTALL_A });
  const lossy = async (request) => {
    await push.callRpc(request);
    throw new Error('socket closed after the cloud committed');
  };
  // ONE batch: an app cycle that loses its answer loses it once, and the
  // recovery is the NEXT cycle. Letting the loop re-send five times here would
  // exercise the retry bound instead of the replay window.
  const lost = await drainA(deviceA, lossy, { maxBatches: 1 });

  assert.equal(lost.acked, 0, 'nothing was acked — the client never saw an answer');
  assert.equal(lost.retried, 1, 'and the operation went back to pending, not to a dead letter');
  assert.deepEqual(outboxStatuses(deviceA), ['pending']);

  const afterFirst = await cloudCounts(cloud);
  assert.equal(afterFirst.observations, 1, 'but the cloud DID commit it');
  assert.equal(afterFirst.receipts, 1);

  // ---- The redelivery. Same op_id, so the cloud answers from its receipt.
  const replayed = await drainA(deviceA, push.callRpc);
  assert.equal(replayed.acked, 1, 'the replay acks — that is what the receipt is for');
  assert.equal(replayed.deadLettered, 0);

  const afterReplay = await cloudCounts(cloud);
  assert.deepEqual(
    { obs: afterReplay.observations, rev: afterReplay.max_rev, receipts: afterReplay.receipts },
    { obs: afterFirst.observations, rev: afterFirst.max_rev, receipts: afterFirst.receipts },
    'REPLAY CHANGES NOTHING: no second row, no new revision, no second receipt',
  );

  // ---- And a third drive, for good measure.
  const third = await drainA(deviceA, push.callRpc);
  assert.equal(third.sent, 0, 'with the row acked there is nothing left to reserve');
  assert.equal((await cloudCounts(cloud)).max_rev, afterFirst.max_rev);

  // ---- B converges once, then re-pulls and applies nothing new.
  const pull = makeCloudPull(cloud, { userId: USER_A, installId: INSTALL_B });
  const first = await pullTo(deviceB, pull.callPull);
  assert.equal(first.applied, 1);

  const again = await pullTo(deviceB, pull.callPull);
  assert.equal(again.received, 0, 'everything is below B cursor, so the cloud offers nothing');
  assert.equal(again.applied, 0);
  assert.equal(localRows(deviceB).length, 1, 'B still holds exactly one row');

  await tearDown(bench);
});

// ===========================================================================
// 3. "Supersession everywhere, never resurrects"
//    (the deletes-never-sync analogue — see the scope ruling in the header)
// ===========================================================================

test('exit test: supersession everywhere, never resurrects (deletes and tombstones are NEVER_SYNC in this scope)', async () => {
  const bench = await standUp();
  const { cloud, deviceA, deviceB, accepted } = bench;

  // A re-captures the same cell at strictly higher quality. Quality beats
  // recency (conflict table row 4) and no clock is consulted, so this is a
  // supersession rather than a tie-break.
  const superseding = acceptObservation(
    scraperDraft({ value: 12999, quality_kind: 'exact', captured_at: CAPTURED_LATER }),
    { db: deviceA, receivedAt: RECV_A },
  );
  assert.equal(superseding.branch, 4, 'the local write model took the supersession branch');
  assert.equal(superseding.superseded_observation_id, accepted.observation_id);

  const push = makeCloudRpc(cloud, { userId: USER_A, installId: INSTALL_A });
  const drained = await drainA(deviceA, push.callRpc);
  assert.equal(drained.sent, 3, 'the insert, the superseding insert, and the update_superseded_by');
  assert.equal(drained.acked, 3);
  assert.equal(drained.deadLettered, 0);

  const cloudAfter = await cloudCounts(cloud);
  assert.equal(cloudAfter.observations, 2, 'both captures are durably stored in the cloud');
  assert.equal(cloudAfter.live, 1, 'and exactly ONE of them is live');
  assert.deepEqual(
    await cloudLiveSyncIds(cloud), [superseding.observation_id],
    'the live cloud row is the NEW capture',
  );

  const pull = makeCloudPull(cloud, { userId: USER_A, installId: INSTALL_B });
  const pulled = await pullTo(deviceB, pull.callPull);
  assert.equal(pulled.quarantined, 0, `nothing was refused: ${JSON.stringify(listQuarantine(deviceB, { orgId: ORG_A }))}`);
  assert.equal(pulled.applied, 2, 'B applied both captures');

  const liveB = localLive(deviceB);
  assert.equal(liveB.length, 1, 'B holds exactly one live cell');
  assert.equal(liveB[0].id, superseding.observation_id, 'and it is the NEW capture');
  assert.equal(liveB[0].value, 12999);

  const supersededB = localRows(deviceB).find((row) => row.id === accepted.observation_id);
  assert.ok(supersededB, 'the old capture is still durably present on B — append-only never drops evidence');
  assert.equal(supersededB.superseded_by, superseding.observation_id, 'and it is marked superseded BY the new one');

  // ---- NOW REPLAY EVERYTHING. Nothing may resurrect the old row anywhere.
  await drainA(deviceA, push.callRpc);
  await pullTo(deviceB, pull.callPull);
  await drainA(deviceA, push.callRpc);
  const finalPull = await pullTo(deviceB, pull.callPull);

  assert.equal(finalPull.applied, 0, 'a replayed pull applies nothing new');

  const cloudFinal = await cloudCounts(cloud);
  assert.equal(cloudFinal.observations, 2, 'the cloud grew no rows');
  assert.equal(cloudFinal.live, 1);
  assert.deepEqual(
    await cloudLiveSyncIds(cloud), [superseding.observation_id],
    'NEVER RESURRECTS: the superseded row did not become live again in the cloud',
  );

  for (const [label, db] of [['A', deviceA], ['B', deviceB]]) {
    const live = localLive(db);
    assert.equal(live.length, 1, `device ${label} still holds exactly one live cell`);
    assert.equal(
      live[0].id, superseding.observation_id,
      `NEVER RESURRECTS: the superseded row did not become live again on device ${label}`,
    );
  }

  await tearDown(bench);
});

// ===========================================================================
// 4. "Revoked user goes dark"
// ===========================================================================

test('exit test: a revoked user goes dark — B pull returns zero rows and A push is refused, retryably', async () => {
  const bench = await standUp();
  const { cloud, deviceA, deviceB } = bench;

  const push = makeCloudRpc(cloud, { userId: USER_A, installId: INSTALL_A });
  const pull = makeCloudPull(cloud, { userId: USER_A, installId: INSTALL_B });

  await drainA(deviceA, push.callRpc);
  const before = await pullTo(deviceB, pull.callPull);
  assert.equal(before.applied, 1, 'while entitled, B sees A work');

  // A second observation, enqueued but NOT yet published.
  acceptObservation(
    scraperDraft({ value: 13500, quality_kind: 'exact', captured_at: CAPTURED_LATER }),
    { db: deviceA, receivedAt: RECV_A },
  );
  const queuedBefore = outboxCount(deviceA);

  // ---- THE REVOCATION. ONE COLUMN, in the cloud, on the membership. `status`
  // is deliberately left alone: `sync_authz.is_active_member` reads
  // `revoked_at IS NULL` as its own condition, so this is the smallest change
  // that revokes, and it proves the predicate rather than a status enum.
  await cloud.query('UPDATE public.org_members SET revoked_at = now() WHERE org_id = $1 AND user_id = $2',
    [ORG_A, USER_A]);

  // ---- B goes dark. RLS is the filter, and it returns nothing.
  const dark = await pullTo(deviceB, pull.callPull);
  assert.equal(dark.received, 0, 'a revoked member sees ZERO rows — the policy is is_entitled(org_id)');
  assert.equal(dark.applied, 0);
  assert.equal(dark.quarantined, 0, 'zero rows is not a refusal; there is simply nothing to refuse');
  assert.equal(localRows(deviceB).length, 1, 'and B keeps only what it already had');

  // ---- A is refused. Typed, in the summary, and the work is not lost.
  const refused = await drainA(deviceA, push.callRpc, { maxBatches: 1 });
  assert.equal(refused.acked, 0, 'nothing acked');
  assert.equal(refused.deadLettered, 0, 'and nothing was thrown away on the first refusal');
  assert.ok(refused.results.length > 0, 'the refusal is reported per operation, not swallowed');
  for (const result of refused.results) {
    assert.equal(result.ok, false);
  }

  const [fault] = push.faults;
  assert.ok(isLiveCallFault(fault), 'the refusal arrived as a typed live-call fault, exactly as the live caller produces');
  assert.equal(fault.status, 403, 'insufficient_privilege surfaces as HTTP 403');
  assert.match(
    fault.message, /not an entitled member/,
    'and the cloud says WHY — this is a typed refusal, not a silent empty result',
  );

  assert.equal(outboxCount(deviceA), queuedBefore, 'ROWS RETRIED, NOT LOST: the queue still holds the work');
  assert.ok(
    outboxStatuses(deviceA).includes('pending'),
    'and it is pending again, ready for the moment entitlement is restored',
  );

  // ---- Restore entitlement: the very same queue drains, with nothing re-enqueued.
  await cloud.query('UPDATE public.org_members SET revoked_at = NULL, status = $1 WHERE org_id = $2 AND user_id = $3',
    ['active', ORG_A, USER_A]);
  const restored = await drainA(deviceA, push.callRpc);
  assert.ok(restored.acked > 0, 'the work survived the revocation and published once entitlement returned');

  await tearDown(bench);
});

// ===========================================================================
// 5. "Cross-org: zero rows"
// ===========================================================================

test('exit test: a second org observation reaches neither device, and its revision does not disturb their cursor', async () => {
  const bench = await standUp();
  const { cloud, deviceA, deviceB } = bench;

  // ---- Org B publishes, through the same real RPC, as its own owner.
  const otherDevice = freshDevice();
  seedAccounts(otherDevice, 'acct-on-other-tenant', SLOT_A);
  acceptObservation(scraperDraft({ org_id: ORG_B, value: 999999 }), { db: otherDevice, receivedAt: RECV_A });
  const otherPush = makeCloudRpc(cloud, { userId: OWNER_B, installId: INSTALL_ORG_B });
  const otherDrain = await drainOutbox(otherDevice, {
    callRpc: otherPush.callRpc,
    orgId: ORG_B,
    installId: INSTALL_ORG_B,
    now: RECV_A,
    maxBatches: 5,
    preflight: {
      settings: { teamSyncEnabled: false, teamAutoSyncEnabled: false },
      deviceId: DEVICE_ORG_B,
      adminWriterDeviceId: DEVICE_ORG_B,
    },
  });
  assert.equal(otherDrain.acked, 1, 'the other tenant really did publish a row');
  assert.equal((await cloudCounts(cloud, ORG_B)).observations, 1);

  // ---- Org A now publishes too, so both orgs hold revisions.
  const push = makeCloudRpc(cloud, { userId: USER_A, installId: INSTALL_A });
  await drainA(deviceA, push.callRpc);
  const orgA = await cloudCounts(cloud, ORG_A);

  // `server_rev` is allocated PER ORG, so the two counters are independent
  // sequences that happen to be spelled with the same numbers.
  assert.equal(orgA.max_rev, 1, 'org A first row is revision 1 of ITS OWN sequence');
  assert.equal((await cloudCounts(cloud, ORG_B)).max_rev, 1, 'and so is org B — the same number, a different stream');

  // ---- Neither device receives it, WITH the client-side org filter...
  const pullB = makeCloudPull(cloud, { userId: USER_A, installId: INSTALL_B });
  const pulledB = await pullTo(deviceB, pullB.callPull);
  assert.equal(pulledB.received, 1, 'B received exactly the one org-A row');
  assert.equal(pulledB.applied, 1);
  assert.equal(localRows(deviceB).length, 1);
  assert.equal(
    localRows(deviceB)[0].value, 12345,
    'and it is org A row — the other tenant 999999 never appeared',
  );

  // ---- ...and WITHOUT it, which is what proves RLS is the real boundary.
  const unfiltered = makeCloudPull(cloud, { userId: USER_A, installId: INSTALL_B }, { withOrgFilter: false });
  const rows = await unfiltered.callPull({ orgId: ORG_A, lastSeenRev: 0, limit: 500 });
  assert.equal(rows.length, 1, 'with NO client-side filter at all, RLS still hands this user exactly one row');
  assert.equal(rows[0].org_id, ORG_A, 'and it belongs to org A');

  // ---- The cursor is undisturbed.
  assert.equal(
    readCursor(deviceB, { orgId: ORG_A }), orgA.max_rev,
    'B cursor sits at org A own revision and was never carried forward by a foreign one',
  );
  const pulledA = await pullTo(deviceA, pullB.callPull);
  assert.equal(pulledA.quarantined, 0, 'A saw no foreign row to quarantine either');

  otherDevice.close();
  await tearDown(bench);
});

// ===========================================================================
// 6. Echo suppression, composed
// ===========================================================================

test('exit test: A pulls its OWN echo — the receipt skips it, nothing is re-applied, nothing re-enqueues', async () => {
  const bench = await standUp();
  const { cloud, deviceA } = bench;

  const push = makeCloudRpc(cloud, { userId: USER_A, installId: INSTALL_A });
  const drained = await drainA(deviceA, push.callRpc);
  assert.equal(drained.receipted, 1, 'the ack recorded a local receipt carrying the cloud revision');

  const rowsBefore = localRows(deviceA);
  const outboxBefore = outboxCount(deviceA);

  const pull = makeCloudPull(cloud, { userId: USER_A, installId: INSTALL_A });
  const echo = await pullTo(deviceA, pull.callPull);

  assert.equal(echo.received, 1, 'the cloud offered A its own row back');
  assert.equal(echo.echoesSkipped, 1, 'ECHO LAYER 1: the receipt matched the revision, so it was skipped outright');
  assert.equal(echo.applied, 0, 'nothing was re-applied');
  assert.equal(echo.noops, 0, 'and it never even reached the identity backstop — layer 1 caught it first');
  assert.equal(echo.quarantined, 0);

  assert.deepEqual(
    localRows(deviceA).map((row) => row.id), rowsBefore.map((row) => row.id),
    'A rows are untouched',
  );
  assert.equal(outboxCount(deviceA), outboxBefore, 'NO RE-ENQUEUE: the outbox row count did not move');
  assert.deepEqual(outboxStatuses(deviceA), ['acked'], 'and the acked operation stayed acked');

  await tearDown(bench);
});

// ===========================================================================
// FINDING OS-P5-F1 — REPAIRED. The resolver seam the composition root joins.
// ===========================================================================

test('OS-P5-F1 (fixed): the UNBRIDGED production resolver resolves, so a pulled row lands on B', async () => {
  // THE DEFECT THIS TEST NOW GUARDS AGAINST, recorded so the regression is
  // recognizable if it ever returns:
  //
  // `sync-driver.js` composes the pull half with `makeSubjectResolver({ db })`.
  // `pull-transport.js` calls that seam with its own row SNAPSHOT, whose keys
  // are camelCase (`subjectRef`), while the resolver used to read only the
  // snake_case cloud shape (`subject_ref`). It therefore answered `null` for
  // EVERY row, and every pulled row quarantined `E_PULL_SUBJECT_UNRESOLVED` —
  // on a device whose accounts resolve the identity perfectly well.
  //
  // It was invisible to both existing suites: tests/subject-resolver.test.js
  // called the resolver with snake_case cloud rows, tests/pull-transport.test.js
  // injected its own stub seam, and nothing before this file drove the two
  // together. Only the joined dual-writer bench could see it.
  //
  // THE FIX: `subject-resolver.js` reads BOTH spellings at the seam boundary,
  // each exactly once. This test now drives the PRODUCTION composition with NO
  // bridge and asserts the row actually lands.
  const bench = await standUp();
  const { cloud, deviceA, deviceB } = bench;

  const push = makeCloudRpc(cloud, { userId: USER_A, installId: INSTALL_A });
  await drainA(deviceA, push.callRpc);

  const pull = makeCloudPull(cloud, { userId: USER_A, installId: INSTALL_B });
  const pulled = await pullObservations(deviceB, {
    callPull: pull.callPull,
    orgId: ORG_A,
    now: RECV_B,
    maxBatches: 5,
    // EXACTLY what sync-driver.js builds — no bridge, no reshaping.
    resolveSubject: makeSubjectResolver({ db: deviceB }),
  });

  assert.equal(pulled.received, 1);
  assert.equal(pulled.applied, 1, 'the production composition applies A row on B');
  assert.equal(pulled.quarantined, 0, 'nothing is quarantined on a device that can resolve the identity');
  assert.equal(listQuarantine(deviceB, { orgId: ORG_A }).length, 0);

  // AND IT LANDED UNDER B OWN DEVICE-LOCAL IDENTITY — the whole point of the
  // seam. A published this row as acct-on-mac-a / instagram_2; B stores it as
  // its own account and its own slot, re-derived from B accounts.
  const rows = localRows(deviceB);
  assert.equal(rows.length, 1, 'B store has the row — two instances DO converge');
  assert.equal(rows[0].subject_id, ACCOUNT_B, 'adopted under B own account id, not A');
  assert.equal(rows[0].platform_key, SLOT_B, 'and under B own platform slot');
  assert.equal(rows[0].subject_ref, SUBJECT_REF, 'while the cross-device identity is carried through unchanged');

  // The unbridged production resolver and the bridged one now agree — the
  // argument shape is no longer a difference that can hide a defect.
  assert.deepEqual(
    makeSubjectResolver({ db: deviceB })({ subjectRef: SUBJECT_REF }),
    bridgedResolver(deviceB)({ subjectRef: SUBJECT_REF }),
  );
  assert.deepEqual(
    makeSubjectResolver({ db: deviceB })({ subjectRef: SUBJECT_REF }),
    { subjectId: ACCOUNT_B, platformKey: SLOT_B },
  );

  await tearDown(bench);
});

// ===========================================================================
// 8. THE FORMERLY-QUARANTINED PLATFORM — the empirical half of OG-12.
//
// Every test above rides on `instagram`, a platform whose rule predates this
// campaign. U3c added rules for `twitch`, `youtubemusic` and `facebook`, and
// the corollary of the resolver design is binding: the inverse index is built
// by RE-RUNNING `deriveIdentity` (subject-resolver.js:180), so a new recipe
// changes the pull-side answer on EVERY device simultaneously and the forward
// and inverse cannot be versioned independently.
//
// That is an argument. This is the measurement: the same matrix, over a subject
// that could not have resolved at all before this unit — A writes, B sees,
// replay changes nothing, supersession never resurrects, A's own echo is
// skipped — and, in the last test, a device that DISAGREES about the identity
// quarantines rather than guessing.
//
// OG-12 said a Mac A census suffices for lift decisions because cross-device
// disagreement fail-closes to pull-quarantine. Both halves of that sentence are
// now measured rather than asserted.
// ===========================================================================

const TWITCH_ACCOUNT_A = 'acct-tw-on-mac-a';
const TWITCH_ACCOUNT_B = 'acct-tw-on-mac-b';
const TWITCH_SLOT_A = 'twitch';
const TWITCH_SLOT_B = 'twitch_3';
const TWITCH_ID = '104958212';

// The id that WOULD have been used before U3c, kept only to state the fact: a
// twitch slot resolved to nothing, so no observation of it could ever converge.
const TWITCH_SUBJECT_REF = deriveIdentity(
  TWITCH_ACCOUNT_A, null, TWITCH_SLOT_A, { externalId: TWITCH_ID },
).subject_ref;

const TWITCH_DEDUP = deriveDedupKey({
  subject_kind: 'platform_account',
  subject_ref: TWITCH_SUBJECT_REF,
  metric: 'followers',
  period_kind: 'day',
  period_bucket: PERIOD_BUCKET,
  collector_id: 'twitch-helix',
});

function seedTwitchAccounts(db, accountId, platformKey, externalId) {
  db.prepare('INSERT INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 0, ?, ?)')
    .run(accountId, 'Elias Thorne', RECV_A, RECV_A);
  db.prepare(
    'INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, username, external_id, created_at, updated_at) '
    + 'VALUES (?, ?, ?, 1, ?, ?, ?, ?)',
  ).run(accountId, platformKey, 'twitch', 'eliasthornemusic', externalId, RECV_A, RECV_A);
}

function twitchDraft(over = {}) {
  return {
    dedup_key: TWITCH_DEDUP,
    subject_type: 'platform_account',
    subject_id: TWITCH_ACCOUNT_A,
    subject_ref: TWITCH_SUBJECT_REF,
    platform_key: TWITCH_SLOT_A,
    metric_key: 'followers',
    org_id: ORG_A,
    period_kind: 'day',
    period_bucket: PERIOD_BUCKET,
    value: 4210,
    value_kind: 'count',
    captured_at: CAPTURED_AT,
    collector_kind: 'api',
    collector_id: 'twitch-helix',
    // The first capture is `rounded` — the twitch scraper emits a rounded
    // follower reading when the Helix follower call fails and only the id path
    // succeeded. The superseding capture below is `exact`, so supersession is
    // decided by QUALITY (conflict table row 4) and no clock is consulted.
    quality_kind: 'rounded',
    source_row_ref: 'helix:users',
    ...over,
  };
}

async function standUpTwitch(bExternalId) {
  const cloud = await freshCloud();
  const deviceA = freshDevice();
  const deviceB = freshDevice();
  seedTwitchAccounts(deviceA, TWITCH_ACCOUNT_A, TWITCH_SLOT_A, TWITCH_ID);
  seedTwitchAccounts(deviceB, TWITCH_ACCOUNT_B, TWITCH_SLOT_B, bExternalId === undefined ? TWITCH_ID : bExternalId);
  return { cloud, deviceA, deviceB };
}

test('OG-12 (empirical): the whole matrix holds for a FORMERLY-QUARANTINED twitch subject', async () => {
  // Fact under test, stated first: before U3c this ref did not exist. A twitch
  // slot took the fail-closed `local:` fallback, so nothing about it could
  // converge no matter how many devices held it.
  assert.equal(TWITCH_SUBJECT_REF, `acct:twitch:user_id:${TWITCH_ID}`);
  assert.equal(
    deriveIdentity(TWITCH_ACCOUNT_A, null, TWITCH_SLOT_A, { username: 'eliasthornemusic' }).sync_eligibility,
    'local_only',
    'the login still resolves to nothing — only the numeric id lifts this row',
  );

  const bench = await standUpTwitch();
  const { cloud, deviceA, deviceB } = bench;
  const accepted = acceptObservation(twitchDraft(), { db: deviceA, receivedAt: RECV_A });

  const push = makeCloudRpc(cloud, { userId: USER_A, installId: INSTALL_A });
  const pull = makeCloudPull(cloud, { userId: USER_A, installId: INSTALL_B });

  // ---- A writes -> B sees, under B's OWN device-local identity.
  const drained = await drainA(deviceA, push.callRpc);
  assert.equal(drained.sent, 1);
  assert.equal(drained.acked, 1);
  assert.equal(drained.deadLettered, 0);

  const pulled = await pullTo(deviceB, pull.callPull);
  assert.equal(pulled.received, 1);
  assert.equal(pulled.applied, 1, 'B applied a twitch row it could not have resolved before this unit');
  assert.equal(pulled.quarantined, 0, `nothing refused: ${JSON.stringify(listQuarantine(deviceB, { orgId: ORG_A }))}`);

  const [rowB] = localRows(deviceB);
  assert.equal(rowB.id, accepted.observation_id, 'D2 ADOPTION holds for the new platform too');
  assert.equal(rowB.value, 4210);
  assert.equal(rowB.dedup_key, TWITCH_DEDUP);
  assert.equal(rowB.subject_ref, TWITCH_SUBJECT_REF, 'the cross-device identity crossed unchanged');
  assert.equal(rowB.subject_id, TWITCH_ACCOUNT_B, 'and resolved to B OWN account');
  assert.equal(rowB.platform_key, TWITCH_SLOT_B, 'and to B OWN slot — the config-slot label never travels');
  assert.equal(outboxCount(deviceB), 0, 'a pulled row never enqueues');

  // The UNBRIDGED production resolver agrees, which is what proves the inverse
  // index really is `deriveIdentity` re-run rather than a second parser that
  // happens to agree on instagram.
  assert.deepEqual(
    makeSubjectResolver({ db: deviceB })({ subjectRef: TWITCH_SUBJECT_REF }),
    { subjectId: TWITCH_ACCOUNT_B, platformKey: TWITCH_SLOT_B },
  );

  // ---- Replay changes nothing.
  await drainA(deviceA, push.callRpc);
  const replay = await pullTo(deviceB, pull.callPull);
  assert.equal(replay.applied, 0, 'a replayed pull applies nothing new');
  assert.equal(localRows(deviceB).length, 1);
  assert.equal((await cloudCounts(cloud)).observations, 1, 'the cloud grew no rows');

  // ---- Supersession, and it never resurrects.
  const superseding = acceptObservation(
    twitchDraft({ value: 4400, quality_kind: 'exact', captured_at: CAPTURED_LATER }),
    { db: deviceA, receivedAt: RECV_A },
  );
  assert.equal(superseding.superseded_observation_id, accepted.observation_id);
  await drainA(deviceA, push.callRpc);
  await pullTo(deviceB, pull.callPull);

  for (const [label, db] of [['A', deviceA], ['B', deviceB]]) {
    const live = localLive(db);
    assert.equal(live.length, 1, `device ${label} holds exactly one live cell`);
    assert.equal(live[0].id, superseding.observation_id, `device ${label} live cell is the NEW capture`);
  }
  await drainA(deviceA, push.callRpc);
  await pullTo(deviceB, pull.callPull);
  assert.deepEqual(await cloudLiveSyncIds(cloud), [superseding.observation_id],
    'NEVER RESURRECTS, on a formerly-quarantined platform too');

  // ---- A pulls its OWN echo: the receipt skips it, nothing re-applies.
  const ownPull = makeCloudPull(cloud, { userId: USER_A, installId: INSTALL_A });
  const outboxBeforeEcho = outboxCount(deviceA);
  const rowsBeforeEcho = localRows(deviceA).length;
  const echo = await pullTo(deviceA, ownPull.callPull, { installId: INSTALL_A });
  assert.equal(echo.applied, 0, 'A own echo is skipped by its receipt');
  assert.equal(echo.quarantined, 0);
  assert.equal(localRows(deviceA).length, rowsBeforeEcho, 'nothing was re-applied on A');
  assert.equal(outboxCount(deviceA), outboxBeforeEcho, 'and the echo enqueued nothing new');

  await tearDown(bench);
});

test('OG-12 (empirical): a device DISAGREEING about the twitch identity QUARANTINES, never guesses', async () => {
  // Device B holds the same login under a DIFFERENT numeric id. Under the old
  // handle-shaped derivations the two devices would have agreed on a
  // login-derived key and merged one artist's evidence onto another's row. With
  // the id as the only input, B simply cannot resolve A's ref — and the
  // four-ring fail-closed stack does the right thing: the row lands in
  // `sync_pull_quarantine`, append-only, for an owner to adjudicate.
  const bench = await standUpTwitch('987654321');
  const { cloud, deviceA, deviceB } = bench;
  acceptObservation(twitchDraft(), { db: deviceA, receivedAt: RECV_A });

  const push = makeCloudRpc(cloud, { userId: USER_A, installId: INSTALL_A });
  const pull = makeCloudPull(cloud, { userId: USER_A, installId: INSTALL_B });
  await drainA(deviceA, push.callRpc);

  const pulled = await pullTo(deviceB, pull.callPull);
  assert.equal(pulled.received, 1);
  assert.equal(pulled.applied, 0, 'B applied NOTHING — an unresolvable identity is never guessed at');
  assert.equal(pulled.quarantined, 1);

  const quarantined = listQuarantine(deviceB, { orgId: ORG_A });
  assert.equal(quarantined.length, 1);
  assert.equal(quarantined[0].reasonCode, QUARANTINE_REASONS.SUBJECT_UNRESOLVED);
  assert.equal(localRows(deviceB).length, 0, 'and no observation row was invented on B');

  // Replaying the pull does not eventually wear the refusal down.
  await pullTo(deviceB, pull.callPull);
  assert.equal(localRows(deviceB).length, 0);

  // The disagreement is B's OWN honest answer, not an accident of the pull path.
  assert.equal(makeSubjectResolver({ db: deviceB })({ subjectRef: TWITCH_SUBJECT_REF }), null);

  await tearDown(bench);
});
