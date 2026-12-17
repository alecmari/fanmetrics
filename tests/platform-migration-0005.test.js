'use strict';

// Unit 2.12 (push half) — local proof for platform migration 0005
// (ingest receipts + the push RPC). Replayed against in-memory PGlite on top of
// the accepted 0001 + 0002 + 0003 + 0004 bytes; 0005 has never been applied to
// any live project and nothing in this file can claim otherwise.
//
// WHAT THE HARNESS SIMULATES, AND THEREFORE WHAT THIS FILE CANNOT PROVE — the
// same caveats tests/platform-migration-0003.test.js and
// tests/platform-migration-0004.test.js record, unchanged: `auth.users`,
// `auth.uid()` and the anon/authenticated/service_role roles are FIXTURE STUBS;
// a GUC is not a JWT; `app.install_id` is ASSERTED, not proven, at device
// granularity. PGlite is ratified as evidence tooling under its documented
// limits (owner rulings intake 2026-08-03, section 6) and is NOT proof of
// hosted-Postgres concurrency, multi-role behaviour, extension availability, or
// version parity.
//
// IN PARTICULAR: every "replay" proven here is a SEQUENTIAL replay (a second
// call in a later transaction on one connection), which is exactly the
// committed-but-response-lost case §2.5 item 4 names. The CONCURRENT race — two
// sessions applying one op_id at the same instant, resolved by the
// unique_violation handler on `ingest_receipts_org_op_uniq` — is structurally
// present in the migration and is NOT exercised here: PGlite is single-
// connection. That bound is stated rather than papered over.
//
// UNLIKE 0004, the RPC under test is SECURITY INVOKER, so every stateful test
// below runs under `SET LOCAL ROLE authenticated`. Running them as the
// migration role would bypass both the grant layer and RLS and would prove
// nothing about the posture this unit claims.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  bootSupabaseLikeDatabase,
  readPlatformMigration,
  probeAs,
} = require('./helpers/pglite-replay.js');

const { deriveDedupKey, derivePeriodBucket } = require('../src/shared/dedup-key.js');

const MIGRATION_0001 = '0001_team_platform_foundation.sql';
const MIGRATION_0002 = '0002_tenant_integrity_invitations.sql';
const MIGRATION_0003 = '0003_grants_policies_role_enforcement.sql';
const MIGRATION_0004 = '0004_sync_envelope_observations.sql';
const MIGRATION_0005 = '0005_ingest_receipts_push.sql';
const STREAM = [MIGRATION_0001, MIGRATION_0002, MIGRATION_0003, MIGRATION_0004, MIGRATION_0005];

const SQL_0004 = readPlatformMigration(MIGRATION_0004);
const SQL_0005 = readPlatformMigration(MIGRATION_0005);

const id = (suffix) => `00000000-0000-4000-8000-${suffix.padStart(12, '0')}`;

const ORG_A = id('0000a1');
const ORG_B = id('0000b1');

const OWNER_A = id('0000a2'); // owner + evidence-writer device => admin-writer
const VIEWER_A = id('0000a4'); // member with a plain (pull-only) device
const OWNER_B = id('0000b2');

const DEV_OWNER_A = id('000dd01');
const DEV_VIEWER_A = id('000dd03');
const DEV_B = id('000dd04');

const INSTALL_A = id('000ee01');
const INSTALL_VIEWER_A = id('000ee03');
const INSTALL_B = id('000ee04');

const SEED_SQL = `
INSERT INTO auth.users (id) VALUES ('${OWNER_A}'), ('${VIEWER_A}'), ('${OWNER_B}');

INSERT INTO public.orgs (id, name, owner_user_id) VALUES
  ('${ORG_A}', 'Org A', '${OWNER_A}'),
  ('${ORG_B}', 'Org B', '${OWNER_B}');

INSERT INTO public.licenses (org_id, seats_total, devices_per_user) VALUES
  ('${ORG_A}', 10, 2),
  ('${ORG_B}', 10, 2);

INSERT INTO public.org_members (org_id, user_id, role, status, revoked_at) VALUES
  ('${ORG_A}', '${OWNER_A}', 'owner', 'active', NULL),
  ('${ORG_A}', '${VIEWER_A}', 'viewer', 'active', NULL),
  ('${ORG_B}', '${OWNER_B}', 'owner', 'active', NULL);

INSERT INTO public.license_seats (org_id, user_id) VALUES
  ('${ORG_A}', '${OWNER_A}'),
  ('${ORG_A}', '${VIEWER_A}'),
  ('${ORG_B}', '${OWNER_B}');

INSERT INTO public.devices
  (id, org_id, user_id, install_id, device_label, revoked_at, evidence_writer_at) VALUES
  ('${DEV_OWNER_A}', '${ORG_A}', '${OWNER_A}', '${INSTALL_A}', 'admin-writer', NULL, now()),
  ('${DEV_VIEWER_A}', '${ORG_A}', '${VIEWER_A}', '${INSTALL_VIEWER_A}', 'viewer-pull-only', NULL, NULL),
  ('${DEV_B}', '${ORG_B}', '${OWNER_B}', '${INSTALL_B}', 'org-b', NULL, now());
`;

const CAPTURED_AT = '2026-07-31T00:10:00Z';
const RECEIVED_AT = '2026-07-31T00:10:05Z';

function cellKey(overrides = {}) {
  return deriveDedupKey({
    subject_kind: 'artist_account',
    subject_ref: 'instagram:max',
    metric: 'followers',
    period_kind: 'day',
    period_bucket: derivePeriodBucket(CAPTURED_AT),
    collector_id: 'scraper.instagram.v3',
    ...overrides,
  });
}

// A LOCAL observations row, shaped exactly as migration 042 stores it and as
// electron/v2/write-models/observations.js hands it to the outbox. The cloud
// column mapping (subject_type -> subject_kind, dropped local-only columns) is
// the adapter's job and is under test here, so the fixture keeps the LOCAL
// names deliberately.
function localRow(over = {}) {
  return {
    id: id('000f0001'),
    dedup_key: cellKey(),
    capture_seq: 1,
    org_id: ORG_A,
    subject_type: 'artist_account',
    subject_id: 'acct-local-1',
    subject_ref: 'instagram:max',
    platform_key: 'instagram_2',
    metric_key: 'followers',
    period_kind: 'day',
    period_bucket: derivePeriodBucket(CAPTURED_AT),
    value: 1234,
    value_kind: 'count',
    absent_reason: null,
    captured_at: CAPTURED_AT,
    received_at: RECEIVED_AT,
    collector_kind: 'dom_scrape',
    collector_id: 'scraper.instagram.v3',
    quality_kind: 'exact',
    quality_claimed: 'exact',
    quality_detail: null,
    confidence: null,
    import_run_id: null,
    source_row_ref: 'scrape:profile',
    superseded_by: null,
    supersedes_tombstone: null,
    sync_eligibility: null,
    synced_at: null,
    created_at: RECEIVED_AT,
    ...over,
  };
}

function insertOp(over = {}) {
  const payload = over.payload || localRow();
  return {
    op_id: 'outop1:insert-default',
    table: 'observations',
    op: 'insert',
    sync_id: payload.id,
    local_rev: 1,
    sync_origin: 'device',
    ...over,
    payload,
  };
}

async function bootStream() {
  return bootSupabaseLikeDatabase(STREAM, { grantsAfter: MIGRATION_0002 });
}

async function freshSeeded() {
  const fresh = await bootStream();
  await fresh.exec(SEED_SQL);
  return fresh;
}

// Call the RPC as a real API request and COMMIT, so a follow-up call in a new
// transaction sees the committed state. `SET LOCAL ROLE` reverts at commit.
async function pushCommitted(db, options) {
  const {
    orgId = ORG_A,
    installId = INSTALL_A,
    userId = OWNER_A,
    schemaVersion = 1,
    ops,
  } = options;
  await db.exec('BEGIN');
  try {
    await db.query('SELECT set_config($1, $2, true)', [
      'request.jwt.claims',
      JSON.stringify({ sub: userId }),
    ]);
    await db.query('SET LOCAL ROLE authenticated');
    const result = await db.query(
      'SELECT public.push_ingest_batch($1, $2, $3, $4) AS out',
      [orgId, installId, schemaVersion, JSON.stringify(ops)],
    );
    await db.exec('COMMIT');
    return result.rows[0].out;
  } catch (error) {
    await db.exec('ROLLBACK');
    throw error;
  }
}

// Same, but the whole call is expected to be refused at the ENVELOPE level.
async function pushRefusal(db, options) {
  try {
    await pushCommitted(db, options);
    return null;
  } catch (error) {
    return error;
  }
}

const only = (envelope) => envelope.results[0];

async function counts(db, orgId = ORG_A) {
  const rows = await db.query(
    `SELECT
       (SELECT count(*)::int FROM public.observations WHERE org_id = $1) AS observations,
       (SELECT count(*)::int FROM public.ingest_receipts WHERE org_id = $1) AS receipts,
       (SELECT coalesce(max(server_rev), 0)::int FROM public.observations WHERE org_id = $1) AS max_rev,
       (SELECT count(*)::int FROM public.observations WHERE org_id = $1 AND superseded_by IS NULL) AS live`,
    [orgId],
  );
  return rows.rows[0];
}

// Strip `--` line comments so prose is never mistaken for executable SQL.
function executableSql(sql) {
  return sql
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n');
}

// ===========================================================================
// A. Application posture
// ===========================================================================

test('0005 applies on top of the accepted 0001-0004 bytes', async () => {
  const db = await bootStream();
  const created = await db.query(`
    SELECT tablename FROM pg_catalog.pg_tables
    WHERE schemaname = 'public' AND tablename = 'ingest_receipts'
  `);
  assert.equal(created.rows.length, 1);
  await db.close();
});

test('0005 is reapplicable: a second application of the same bytes succeeds', async () => {
  const db = await bootStream();
  await db.exec(SQL_0005);
  await db.exec(SQL_0005);
  await db.close();
});

test('0004 STILL PASSES ITS OWN SHAPE ASSERTIONS after 0005 — the reconciliation weakens nothing', async () => {
  // 0004's assertion block re-runs on every application and aborts on a
  // weakened posture (a client INSERT privilege, a settled register-M2 branch,
  // a widened live-cell index, a stray grant option). Replaying 0004's bytes on
  // top of 0005 is therefore a direct proof that 0005's additive objects did
  // not relax anything 0004 closed.
  const db = await bootStream();
  await db.exec(SQL_0004);
  await db.exec(SQL_0005);
  await db.close();
});

test('0005 aborts fail-closed when 0004 has not been applied', async () => {
  const bare = await bootSupabaseLikeDatabase(
    [MIGRATION_0001, MIGRATION_0002, MIGRATION_0003],
    { grantsAfter: MIGRATION_0002 },
  );
  await assert.rejects(
    () => bare.exec(SQL_0005),
    /migration 0005 precondition failed/,
    'without 0004 there is no observations table and no gateway to adapt to; the migration must refuse rather than degrade',
  );
  await bare.close();
});

// ===========================================================================
// B. §2.5 item 4 — the receipt table's shape
// ===========================================================================

test('ingest_receipts carries UNIQUE (org_id, op_id), non-partial, in that order', async () => {
  const db = await bootStream();
  const idx = await db.query(`
    SELECT i.indisunique AS is_unique,
           i.indnkeyatts AS key_count,
           pg_catalog.pg_get_expr(i.indpred, i.indrelid) AS pred,
           (SELECT array_agg(a.attname ORDER BY k.ord)
              FROM unnest(i.indkey::int[]) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_catalog.pg_attribute a
                ON a.attrelid = i.indrelid AND a.attnum = k.attnum
             WHERE k.ord <= i.indnkeyatts) AS cols
      FROM pg_catalog.pg_index i
     WHERE i.indexrelid = 'public.ingest_receipts_org_op_uniq'::regclass
  `);
  assert.equal(idx.rows.length, 1);
  assert.equal(idx.rows[0].is_unique, true);
  assert.equal(Number(idx.rows[0].key_count), 2);
  assert.deepEqual(idx.rows[0].cols, ['org_id', 'op_id']);
  assert.equal(idx.rows[0].pred, null, 'a partial idempotency key would let some ops replay twice');
  await db.close();
});

test('receipts are APPEND-ONLY: no client role holds UPDATE, DELETE or TRUNCATE, and anon holds nothing', async () => {
  const db = await bootStream();
  const privs = await db.query(`
    SELECT rolname, priv, has_table_privilege(rolname, 'public.ingest_receipts', priv) AS held
      FROM unnest(ARRAY['authenticated', 'anon']) AS rolname
     CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS priv
  `);
  const held = new Set(privs.rows.filter((r) => r.held).map((r) => `${r.rolname}/${r.priv}`));
  assert.deepEqual([...held].sort(), ['authenticated/INSERT', 'authenticated/SELECT']);
  await db.close();
});

test('the per-org revision counter is unreachable from a client session (schema USAGE and table privileges both absent)', async () => {
  const db = await bootStream();
  const schema = await db.query(`
    SELECT rolname, has_schema_privilege(rolname, 'sync_ingest', 'USAGE') AS usage
      FROM unnest(ARRAY['authenticated', 'anon']) AS rolname
  `);
  assert.deepEqual(schema.rows.map((r) => r.usage), [false, false]);

  const probe = await probeAs(
    db,
    { role: 'authenticated', userId: OWNER_A },
    'SELECT last_server_rev FROM sync_ingest.org_server_rev',
  );
  assert.equal(probe.ok, false);
  assert.match(probe.error.message, /permission denied for schema sync_ingest/i);
  await db.close();
});

// ===========================================================================
// C. §2.5 item 4 — apply, allocate, receipt, replay
// ===========================================================================

test('a push applies the row, allocates server_rev, and writes exactly one receipt', async () => {
  const db = await freshSeeded();
  const envelope = await pushCommitted(db, { ops: [insertOp({ op_id: 'outop1:one' })] });

  assert.equal(envelope.schema_version, 1);
  assert.equal(envelope.results.length, 1);
  const result = only(envelope);
  assert.equal(result.op_id, 'outop1:one');
  assert.equal(result.ok, true);
  assert.equal(result.replayed, false);
  assert.equal(result.result.op, 'insert');
  assert.equal(result.result.table, 'observations');
  assert.equal(result.result.server_rev, 1);
  assert.equal(result.result.sync_id, id('000f0001'));

  const after = await counts(db);
  assert.deepEqual(after, { observations: 1, receipts: 1, max_rev: 1, live: 1 });

  // The envelope columns the adapter is responsible for.
  const row = await db.query('SELECT * FROM public.observations WHERE org_id = $1', [ORG_A]);
  assert.equal(row.rows[0].sync_id, id('000f0001'), 'the device-minted local id is carried as sync_id');
  assert.equal(row.rows[0].subject_kind, 'artist_account', 'subject_type maps to the cloud subject_kind');
  assert.equal(row.rows[0].sync_eligibility, 'eligible');
  assert.equal(row.rows[0].origin_install_id, INSTALL_A, 'provenance is stamped from the device session');
  assert.equal(row.rows[0].source_row_ref, 'scrape:profile', 'register M2: the locator passes through verbatim');
  assert.equal(row.rows[0].dedup_key, cellKey(), 'the opaque key is stored byte-for-byte, never re-derived');
  await db.close();
});

test('REPLAY: a committed-but-response-lost push retried later returns the ORIGINAL stored result and applies nothing twice', async () => {
  const db = await freshSeeded();
  const first = await pushCommitted(db, { ops: [insertOp({ op_id: 'outop1:lost' })] });
  const before = await counts(db);

  // A separate transaction — the committed-but-response-lost case verbatim.
  const second = await pushCommitted(db, { ops: [insertOp({ op_id: 'outop1:lost' })] });

  assert.equal(only(second).ok, true);
  assert.equal(only(second).replayed, true, 'the second answer must be visibly a replay');
  assert.deepEqual(
    only(second).result,
    only(first).result,
    'the stored result is returned VERBATIM — not a recomputed one',
  );

  const after = await counts(db);
  assert.deepEqual(after, before, 'row count, receipt count and server_rev are all unchanged by a replay');
  assert.equal(after.observations, 1);
  assert.equal(after.max_rev, 1, 'a replay allocates no revision');
  await db.close();
});

test('REPLAY holds for a duplicate inside ONE batch: the second occurrence answers from the receipt', async () => {
  const db = await freshSeeded();
  const envelope = await pushCommitted(db, {
    ops: [insertOp({ op_id: 'outop1:dupe' }), insertOp({ op_id: 'outop1:dupe' })],
  });
  assert.equal(envelope.results.length, 2);
  assert.equal(envelope.results[0].replayed, false);
  assert.equal(envelope.results[1].replayed, true);
  assert.deepEqual(envelope.results[1].result, envelope.results[0].result);

  const after = await counts(db);
  assert.equal(after.observations, 1);
  assert.equal(after.receipts, 1);
  await db.close();
});

test('a REFUSED operation writes no receipt, so a corrected retry can still succeed', async () => {
  const db = await freshSeeded();
  const bad = await pushCommitted(db, {
    ops: [insertOp({ op_id: 'outop1:fixme', payload: localRow({ sync_eligibility: 'local_only' }) })],
  });
  assert.equal(only(bad).ok, false);

  const receipts = await db.query(
    'SELECT count(*)::int AS n FROM public.ingest_receipts WHERE op_id = $1',
    ['outop1:fixme'],
  );
  assert.equal(receipts.rows[0].n, 0, 'receipting a failure would make every transient refusal permanent');

  const good = await pushCommitted(db, { ops: [insertOp({ op_id: 'outop1:fixme' })] });
  assert.equal(only(good).ok, true);
  assert.equal(only(good).replayed, false);
  await db.close();
});

// ===========================================================================
// D. D1 — per-org, commit-ordered server_rev
// ===========================================================================

test('server_rev is STRICTLY MONOTONIC per org across commits', async () => {
  const db = await freshSeeded();
  const revs = [];
  for (let n = 1; n <= 4; n += 1) {
    const key = cellKey({ metric: `followers_${n}` });
    const envelope = await pushCommitted(db, {
      ops: [
        insertOp({
          op_id: `outop1:mono-${n}`,
          payload: localRow({ id: id(`000f10${n}`), dedup_key: key }),
        }),
      ],
    });
    assert.equal(only(envelope).ok, true, JSON.stringify(only(envelope)));
    revs.push(only(envelope).result.server_rev);
  }
  assert.deepEqual(revs, [1, 2, 3, 4]);
  for (let i = 1; i < revs.length; i += 1) {
    assert.ok(revs[i] > revs[i - 1], 'each commit must take a strictly greater revision');
  }
  await db.close();
});

test('server_rev is INDEPENDENT across orgs — one org never advances another org cursor', async () => {
  const db = await freshSeeded();
  const a1 = await pushCommitted(db, { ops: [insertOp({ op_id: 'outop1:a1' })] });
  const b1 = await pushCommitted(db, {
    orgId: ORG_B,
    installId: INSTALL_B,
    userId: OWNER_B,
    ops: [
      insertOp({
        op_id: 'outop1:b1',
        payload: localRow({ id: id('000f0b01'), org_id: ORG_B }),
      }),
    ],
  });
  const a2 = await pushCommitted(db, {
    ops: [
      insertOp({
        op_id: 'outop1:a2',
        payload: localRow({ id: id('000f0a02'), dedup_key: cellKey({ metric: 'listeners' }) }),
      }),
    ],
  });

  assert.equal(only(a1).result.server_rev, 1);
  assert.equal(only(b1).result.server_rev, 1, "org B's counter starts at 1 regardless of org A's traffic");
  assert.equal(only(a2).result.server_rev, 2, "org A's counter is untouched by org B's commit");
  await db.close();
});

test('no client role may write server_rev, by privilege or by statement', async () => {
  const db = await freshSeeded();
  await pushCommitted(db, { ops: [insertOp({ op_id: 'outop1:rev-guard' })] });

  const privs = await db.query(`
    SELECT rolname, priv, has_column_privilege(rolname, 'public.observations', 'server_rev', priv) AS held
      FROM unnest(ARRAY['authenticated', 'anon']) AS rolname
     CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE']) AS priv
  `);
  const writable = privs.rows.filter((r) => r.held && r.priv !== 'SELECT');
  assert.deepEqual(writable, [], 'a client that could write server_rev would own the pull cursor ordering');

  const probe = await probeAs(
    db,
    { role: 'authenticated', userId: OWNER_A, installId: INSTALL_A },
    'UPDATE public.observations SET server_rev = 999 WHERE org_id = $1',
    [ORG_A],
  );
  assert.equal(probe.ok, false);
  assert.match(probe.error.message, /permission denied/i);
  await db.close();
});

test('D3: no column literally named rev exists on anything 0005 creates', async () => {
  const db = await bootStream();
  const offenders = await db.query(`
    SELECT c.relname
      FROM pg_catalog.pg_attribute a
      JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
     WHERE a.attname = 'rev' AND a.attnum > 0 AND NOT a.attisdropped
       AND c.relname IN ('ingest_receipts', 'org_server_rev', 'observations')
  `);
  assert.deepEqual(offenders.rows, []);
  await db.close();
});

// ===========================================================================
// E. §2.5 item 5 — the hard-coded allowlist
// ===========================================================================

test('ALLOWLIST: an unknown table is refused with a typed error and applies nothing', async () => {
  const db = await freshSeeded();
  const envelope = await pushCommitted(db, {
    ops: [insertOp({ op_id: 'outop1:bad-table', table: 'devices' })],
  });
  const result = only(envelope);
  assert.equal(result.ok, false);
  assert.equal(result.error_code, 'E_INGEST_TABLE_NOT_ALLOWED');
  assert.match(result.error_message, /not on the ingest allowlist/);

  const after = await counts(db);
  assert.equal(after.observations, 0);
  assert.equal(after.receipts, 0);
  await db.close();
});

test('ALLOWLIST: an unknown operation is refused with a typed error and applies nothing', async () => {
  const db = await freshSeeded();
  const envelope = await pushCommitted(db, {
    ops: [insertOp({ op_id: 'outop1:bad-op', op: 'delete' })],
  });
  const result = only(envelope);
  assert.equal(result.ok, false);
  assert.equal(result.error_code, 'E_INGEST_OP_NOT_ALLOWED');

  const after = await counts(db);
  assert.equal(after.observations, 0);
  assert.equal(after.receipts, 0);
  await db.close();
});

test('ALLOWLIST: one refused operation does not discard the batch operations around it', async () => {
  const db = await freshSeeded();
  const envelope = await pushCommitted(db, {
    ops: [
      insertOp({ op_id: 'outop1:mix-1' }),
      insertOp({ op_id: 'outop1:mix-2', table: 'comments' }),
      insertOp({
        op_id: 'outop1:mix-3',
        payload: localRow({ id: id('000f0303'), dedup_key: cellKey({ metric: 'reach' }) }),
      }),
    ],
  });
  assert.deepEqual(envelope.results.map((r) => r.ok), [true, false, true]);
  assert.deepEqual(envelope.results.map((r) => r.op_id), ['outop1:mix-1', 'outop1:mix-2', 'outop1:mix-3']);

  const after = await counts(db);
  assert.equal(after.observations, 2);
  assert.equal(after.receipts, 2, 'only the two applied operations are receipted');
  await db.close();
});

test('the allowlist is HARD-CODED in the function body and the body carries no dynamic SQL', async () => {
  const db = await bootStream();
  const fn = await db.query(`
    SELECT p.prosrc AS body, p.prosecdef AS definer
      FROM pg_catalog.pg_proc p
     WHERE p.oid = 'public.push_ingest_batch(uuid, uuid, integer, jsonb)'::regprocedure
  `);
  assert.equal(fn.rows.length, 1);
  assert.equal(fn.rows[0].definer, false, '§2.5 item 5 requires SECURITY INVOKER so RLS filters rows');
  assert.match(fn.rows[0].body, /'observations'/);
  assert.match(fn.rows[0].body, /'insert'/);
  assert.match(fn.rows[0].body, /'update_superseded_by'/);
  assert.equal(
    /(^|[^A-Za-z0-9_])execute\s/i.test(fn.rows[0].body),
    false,
    'per-table/op adapters, no unconstrained dynamic SQL',
  );
  await db.close();
});

test('0005 does NOT re-type the sync denylist — the copy still lives nowhere', () => {
  // 0004 states the binding rule ("a copied denylist drifts silently", so the
  // live constant is the single source). A positive allowlist of exactly one
  // table is strictly stronger and cannot drift. FU-SY-6 moved that constant
  // out of the excised electron/mesh/** into the frozen snapshot that
  // outbox-preflight itself reads.
  const { LEGACY_SYNC_DENYLIST: NEVER_SYNC_TABLES } = require('../electron/v2/sync/oplog-shape.js');
  const executable = executableSql(SQL_0005);
  for (const name of Object.keys(NEVER_SYNC_TABLES)) {
    assert.equal(
      executable.includes(`'${name}'`),
      false,
      `0005 must not transcribe the denylisted name ${name} as an enforcement literal`,
    );
  }
});

// ===========================================================================
// F. §2.5 item 5 — the EXECUTE privilege matrix
// ===========================================================================

test('EXECUTE on the push RPC is granted to authenticated ONLY — not anon, not PUBLIC, and not delegable', async () => {
  const db = await bootStream();
  const signature = 'public.push_ingest_batch(uuid, uuid, integer, jsonb)';
  const matrix = await db.query(
    `SELECT
       has_function_privilege('authenticated', $1, 'EXECUTE') AS auth_execute,
       has_function_privilege('authenticated', $1, 'EXECUTE WITH GRANT OPTION') AS auth_grant_option,
       has_function_privilege('anon', $1, 'EXECUTE') AS anon_execute,
       EXISTS (
         SELECT 1 FROM pg_catalog.pg_proc p, aclexplode(p.proacl) a
          WHERE p.oid = $1::regprocedure AND a.grantee = 0
       ) AS public_any`,
    [signature],
  );
  assert.deepEqual(matrix.rows[0], {
    auth_execute: true,
    auth_grant_option: false,
    anon_execute: false,
    public_any: false,
  });
  await db.close();
});

test('anon cannot call the push RPC at all — refused at the GRANT layer', async () => {
  const db = await freshSeeded();
  const probe = await probeAs(
    db,
    { role: 'anon' },
    'SELECT public.push_ingest_batch($1, $2, 1, $3::jsonb)',
    [ORG_A, INSTALL_A, JSON.stringify([insertOp()])],
  );
  assert.equal(probe.ok, false);
  // anon holds nothing: 0003 removed its USAGE on the public schema, so the
  // refusal lands one layer EARLIER than the function grant. Either message is
  // a grant-layer denial; asserting both keeps the test honest about which one
  // actually fired.
  assert.match(
    probe.error.message,
    /permission denied for (schema public|function push_ingest_batch)/i,
  );
  await db.close();
});

test('a hand-granted anon EXECUTE on the push RPC is revoked on reapplication', async () => {
  const db = await bootStream();
  await db.exec(
    'GRANT EXECUTE ON FUNCTION public.push_ingest_batch(uuid, uuid, integer, jsonb) TO anon',
  );
  await db.exec(SQL_0005);
  const after = await db.query(
    `SELECT has_function_privilege('anon', $1, 'EXECUTE') AS held`,
    ['public.push_ingest_batch(uuid, uuid, integer, jsonb)'],
  );
  assert.equal(after.rows[0].held, false);
  await db.close();
});

// ===========================================================================
// G. Contract §5.1 — a local_only row may never be published
// ===========================================================================

test('a local_only payload is REFUSED with a typed error, never inserted and never rewritten to eligible', async () => {
  const db = await freshSeeded();
  const envelope = await pushCommitted(db, {
    ops: [insertOp({ op_id: 'outop1:local-only', payload: localRow({ sync_eligibility: 'local_only' }) })],
  });
  const result = only(envelope);
  assert.equal(result.ok, false);
  assert.equal(result.error_code, 'E_INGEST_LOCAL_ONLY_REFUSED');
  assert.match(result.error_message, /local_only/);

  const after = await counts(db);
  assert.equal(after.observations, 0, 'a local_only row must not reach the cloud mirror by any route');
  await db.close();
});

test('an UNKNOWN sync_eligibility term is refused rather than mapped to eligible', async () => {
  const db = await freshSeeded();
  const envelope = await pushCommitted(db, {
    ops: [insertOp({ op_id: 'outop1:weird', payload: localRow({ sync_eligibility: 'pending_review' }) })],
  });
  assert.equal(only(envelope).ok, false);
  assert.equal(only(envelope).error_code, 'E_INGEST_PAYLOAD_INVALID');
  assert.equal((await counts(db)).observations, 0);
  await db.close();
});

// ===========================================================================
// H. §D — the device session convention (0003 register item 2 / 0004's GUC)
// ===========================================================================

test('the RPC refuses when no install id is supplied — there is no session-less mode', async () => {
  const db = await freshSeeded();
  const error = await pushRefusal(db, { installId: null, ops: [insertOp()] });
  assert.ok(error, 'a null p_install_id must abort the call');
  assert.match(error.message, /p_install_id is required/);
  assert.equal((await counts(db)).observations, 0);
  await db.close();
});

test('the RPC sets app.install_id as its FIRST ACT, so the gateway and the row guards see the same device', async () => {
  const db = await freshSeeded();
  await pushCommitted(db, { ops: [insertOp({ op_id: 'outop1:guc' })] });
  const rows = await db.query(
    'SELECT origin_install_id FROM public.observations WHERE org_id = $1',
    [ORG_A],
  );
  assert.equal(rows.rows[0].origin_install_id, INSTALL_A);
  const receipt = await db.query(
    'SELECT origin_install_id FROM public.ingest_receipts WHERE op_id = $1',
    ['outop1:guc'],
  );
  assert.equal(
    receipt.rows[0].origin_install_id,
    INSTALL_A,
    'the receipt is bound to the same device context, by its own row guard',
  );
  await db.close();
});

test('a non-evidence-writer device is refused with the typed not_evidence_writer error', async () => {
  const db = await freshSeeded();
  const error = await pushRefusal(db, {
    installId: INSTALL_VIEWER_A,
    userId: VIEWER_A,
    ops: [insertOp()],
  });
  assert.ok(error);
  assert.match(error.message, /not_evidence_writer/);
  assert.equal((await counts(db)).observations, 0);
  await db.close();
});

test("naming another org's device buys nothing — the §D predicate resolves it against public.devices", async () => {
  const db = await freshSeeded();
  const error = await pushRefusal(db, { installId: INSTALL_B, ops: [insertOp()] });
  assert.ok(error);
  assert.match(error.message, /not_evidence_writer/);
  await db.close();
});

test('CROSS-ORG: an entitled writer cannot push into an org it does not belong to', async () => {
  const db = await freshSeeded();
  const error = await pushRefusal(db, {
    orgId: ORG_B,
    installId: INSTALL_A,
    userId: OWNER_A,
    ops: [insertOp({ payload: localRow({ org_id: ORG_B }) })],
  });
  assert.ok(error);
  assert.match(error.message, /not an entitled member of this org/);
  assert.equal((await counts(db, ORG_B)).observations, 0);
  await db.close();
});

test('an unsupported payload schema version aborts the whole call', async () => {
  const db = await freshSeeded();
  const error = await pushRefusal(db, { schemaVersion: 2, ops: [insertOp()] });
  assert.ok(error);
  assert.match(error.message, /unsupported payload schema version 2/);
  assert.equal((await counts(db)).observations, 0);
  await db.close();
});

test('an operation with no op_id aborts the whole call — a result could not be matched to it', async () => {
  const db = await freshSeeded();
  const error = await pushRefusal(db, { ops: [insertOp({ op_id: '' })] });
  assert.ok(error);
  assert.match(error.message, /must carry a non-empty op_id/);
  await db.close();
});

// ===========================================================================
// I. Contract §8.5 — the update_superseded_by adapter and the live-cell index
// ===========================================================================

test('§8.5: the device pair (insert, update_superseded_by) promotes the successor and leaves exactly ONE live row', async () => {
  const db = await freshSeeded();
  const key = cellKey();
  const INCUMBENT = id('000f0a11');
  const SUCCESSOR = id('000f0a12');

  const first = await pushCommitted(db, {
    ops: [
      insertOp({
        op_id: 'outop1:incumbent',
        payload: localRow({ id: INCUMBENT, dedup_key: key, capture_seq: 1, quality_kind: 'rounded', quality_claimed: 'rounded' }),
      }),
    ],
  });
  assert.equal(only(first).ok, true, JSON.stringify(only(first)));

  // The device promoted the successor locally, so its payload names no
  // predecessor. §8.5 step 3(a): it must still ARRIVE SUBORDINATE.
  const second = await pushCommitted(db, {
    ops: [
      insertOp({
        op_id: 'outop1:successor',
        payload: localRow({ id: SUCCESSOR, dedup_key: key, capture_seq: 2 }),
      }),
    ],
  });
  assert.equal(only(second).ok, true, JSON.stringify(only(second)));

  const midway = await counts(db);
  assert.equal(midway.observations, 2);
  assert.equal(midway.live, 1, 'exactly one live row at every uniqueness check — the incumbent is still it');

  const third = await pushCommitted(db, {
    ops: [
      {
        op_id: 'outop1:promote',
        table: 'observations',
        op: 'update_superseded_by',
        payload: { id: INCUMBENT, superseded_by: SUCCESSOR },
      },
    ],
  });
  assert.equal(only(third).ok, true, JSON.stringify(only(third)));
  assert.equal(only(third).result.op, 'update_superseded_by');

  const final = await db.query(
    'SELECT sync_id, superseded_by, server_rev FROM public.observations WHERE org_id = $1 ORDER BY capture_seq',
    [ORG_A],
  );
  const [incumbent, successor] = final.rows;
  assert.equal(incumbent.sync_id, INCUMBENT);
  assert.equal(successor.sync_id, SUCCESSOR);
  assert.notEqual(incumbent.superseded_by, null, 'the incumbent now points at its successor');
  assert.equal(successor.superseded_by, null, '§8.5 step 3(c): the successor is the live head');

  const after = await counts(db);
  assert.equal(after.live, 1, 'the promotion never leaves the cell with zero or two live rows');
  assert.ok(
    Number(after.max_rev) > Number(midway.max_rev),
    'an envelope mutation allocates a fresh revision so a puller can see it',
  );
  await db.close();
});

test('§8.5: replaying the promotion operation returns the stored result and moves nothing', async () => {
  const db = await freshSeeded();
  const key = cellKey();
  const INCUMBENT = id('000f0b11');
  const SUCCESSOR = id('000f0b12');
  await pushCommitted(db, {
    ops: [insertOp({ op_id: 'outop1:i2', payload: localRow({ id: INCUMBENT, dedup_key: key, capture_seq: 1 }) })],
  });
  await pushCommitted(db, {
    ops: [insertOp({ op_id: 'outop1:s2', payload: localRow({ id: SUCCESSOR, dedup_key: key, capture_seq: 2 }) })],
  });
  const promote = {
    op_id: 'outop1:p2',
    table: 'observations',
    op: 'update_superseded_by',
    payload: { id: INCUMBENT, superseded_by: SUCCESSOR },
  };
  const first = await pushCommitted(db, { ops: [promote] });
  const before = await counts(db);

  const replayed = await pushCommitted(db, { ops: [promote] });
  assert.equal(only(replayed).replayed, true);
  assert.deepEqual(only(replayed).result, only(first).result);
  assert.deepEqual(await counts(db), before);
  await db.close();
});

test('a supersession naming a local row that has no cloud row yet is refused with a typed error', async () => {
  const db = await freshSeeded();
  await pushCommitted(db, { ops: [insertOp({ op_id: 'outop1:solo' })] });
  const envelope = await pushCommitted(db, {
    ops: [
      {
        op_id: 'outop1:orphan',
        table: 'observations',
        op: 'update_superseded_by',
        payload: { id: id('000f0001'), superseded_by: id('000fdead') },
      },
    ],
  });
  assert.equal(only(envelope).ok, false);
  assert.equal(only(envelope).error_code, 'E_INGEST_UNRESOLVED_SYNC_REF');

  const rows = await db.query('SELECT superseded_by FROM public.observations WHERE org_id = $1', [ORG_A]);
  assert.equal(rows.rows[0].superseded_by, null, 'a refused supersession moves nothing');
  await db.close();
});

test('an insert whose payload names an unpublished predecessor is refused rather than silently unlinked', async () => {
  const db = await freshSeeded();
  const envelope = await pushCommitted(db, {
    ops: [
      insertOp({
        op_id: 'outop1:sub-orphan',
        payload: localRow({ superseded_by: id('000fbeef') }),
      }),
    ],
  });
  assert.equal(only(envelope).ok, false);
  assert.equal(only(envelope).error_code, 'E_INGEST_UNRESOLVED_SYNC_REF');
  assert.equal((await counts(db)).observations, 0);
  await db.close();
});

test('a subordinate insert (the device stored it under the incumbent) lands subordinate in the cloud too', async () => {
  const db = await freshSeeded();
  const key = cellKey();
  const LIVE = id('000f0c11');
  const LOSER = id('000f0c12');
  await pushCommitted(db, {
    ops: [insertOp({ op_id: 'outop1:live', payload: localRow({ id: LIVE, dedup_key: key, capture_seq: 1 }) })],
  });
  const envelope = await pushCommitted(db, {
    ops: [
      insertOp({
        op_id: 'outop1:loser',
        payload: localRow({ id: LOSER, dedup_key: key, capture_seq: 2, superseded_by: LIVE, value: 999 }),
      }),
    ],
  });
  assert.equal(only(envelope).ok, true, JSON.stringify(only(envelope)));

  const after = await counts(db);
  assert.equal(after.observations, 2);
  assert.equal(after.live, 1, 'the incumbent stays live; the competitor is stored durably beneath it');
  await db.close();
});

// ===========================================================================
// J. Register M2 — the locator is still unruled after 0005
// ===========================================================================

test('register M2 stays OPEN: source_row_ref passes through opaquely and 0005 adds no constraint or index over it', async () => {
  const db = await freshSeeded();
  await pushCommitted(db, {
    ops: [
      insertOp({ op_id: 'outop1:m2-a', payload: localRow({ source_row_ref: 'run:abc#17' }) }),
      insertOp({
        op_id: 'outop1:m2-b',
        payload: localRow({
          id: id('000f0d02'),
          dedup_key: cellKey({ metric: 'saves' }),
          source_row_ref: null,
        }),
      }),
    ],
  });
  const rows = await db.query(
    'SELECT source_row_ref FROM public.observations WHERE org_id = $1 ORDER BY sync_id',
    [ORG_A],
  );
  assert.deepEqual(rows.rows.map((r) => r.source_row_ref), ['run:abc#17', null]);

  // 0004's own M2 assertions re-run on a reapplication and abort if 0005 added
  // anything touching the locator; this is the direct catalog form of the same
  // question.
  const touching = await db.query(`
    SELECT c.conname
      FROM pg_catalog.pg_constraint c
     WHERE c.conrelid = 'public.observations'::regclass
       AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%source_row_ref%'
  `);
  assert.deepEqual(touching.rows, []);
  await db.close();
});
