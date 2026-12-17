'use strict';

// Unit 2.10 — local proof for platform migration 0004 (observation sync
// envelope). Replayed against in-memory PGlite on top of the accepted 0001 +
// 0002 + 0003 bytes; 0004 has never been applied to any live project and
// nothing in this file can claim otherwise.
//
// WHAT THE HARNESS SIMULATES, AND THEREFORE WHAT THIS FILE CANNOT PROVE — the
// same caveats tests/platform-migration-0003.test.js records, unchanged:
// `auth.users`, `auth.uid()` and the anon/authenticated/service_role roles are
// FIXTURE STUBS; a GUC is not a JWT; `app.install_id` is ASSERTED, not proven,
// at device granularity. PGlite is ratified as evidence tooling under its
// documented limits (owner rulings intake 2026-08-03, section 6) and is NOT
// proof of hosted-Postgres concurrency, multi-role behaviour, extension
// availability, or version parity.
//
// This file carries acceptance gates (b) and (c) for the unit:
//   (b) the envelope's key derivation matches Option A and no envelope field
//       assumes an unpinned register-M2 branch;
//   (c) writer-eligibility enforces the admin-writer denylist.
// Gate (b)'s derivation half lives in tests/sync-envelope-dedup-key.test.js;
// what is proven HERE is that the schema accepts exactly what that module
// mints, stores it opaquely, and settles no M2 branch in the process.
//
// ROUND-2: seven protected-zone audit findings are closed in the migration and
// each one has a REGRESSION here. They are marked `F1:` .. `F7:` in the test
// names so a later reader can find the repro that a closure exists for:
//   F1 provenance is sink-stamped (section E)
//   F2 supersession is monotonic (section H)
//   F3 every Option A identity input is required (section G)
//   F4 the live-cell assertion compares exact columns + predicate (section I)
//   F5 the Rider 4 assertion compares the generation expression (section D)
//   F6 the M2 assertion rejects constraints too (section C)
//   F7 reapplication re-revokes DELETE (section J)
//
// ROUND-3: four further findings are closed and marked `R1:` .. `R4:`.
//   R1 the round-2 guard over-closed and broke contract §8.5's own canonical
//      promotion -> the legal sequence is encoded exactly (section H)
//   R2 deleted_at was not monotonic (section H)
//   R3 the M2 assertion was evadable by a whole-row function wrapper (section C)
//   R4 reapplication left a stray grant option on the gateway (section J)
//
// ONE ROUND-2 ASSERTION IS REWRITTEN, and only this one: the F2 four-update
// sequence's `u1` comment claimed the round-2 semantics. The sequence, its four
// outcomes and its final state assertion are UNCHANGED — u2 still refuses,
// because condition (ii) of the R1 rule (no other row was superseded by the row
// being cleared) holds for the canonical promotion and fails for that
// resurrection. Nothing else in the round-two file is weakened.
//
// 2.10-F1 (bounded follow-up, additions only): two further review findings
// against the frozen round-3 candidate, each with its own regression:
//   HIGH  tombstone immutability was bypassed by the R1 legal-promotion
//         branch's early return, so a single UPDATE combining the legal
//         superseded_by clear with an illegal deleted_at clear succeeded
//         (section H2) — plus a companion proving the legitimate promotion
//         (no deleted_at touch) still completes.
//   MAJOR the M2 function-body scan (R3) compared case-sensitively, so a
//         function body spelling the locator in upper case evaded it
//         (section H3) — plus a companion proving an unrelated function does
//         not trip the scan.
//
// WRITE PATH. Round 1 let a client INSERT directly. It no longer can: the
// INSERT privilege is granted to nobody and `public.publish_observation` is the
// only door. Every publishing test therefore goes through that function, and
// the refusal of a direct INSERT is itself asserted (section E).

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  bootSupabaseLikeDatabase,
  readPlatformMigration,
  inRollback,
  withRequest,
  probeAs,
} = require('./helpers/pglite-replay.js');

const { deriveDedupKey, derivePeriodBucket } = require('../src/shared/dedup-key.js');

// The LIVE denylist constant. Read, never re-typed: "a copied denylist drifts
// silently" (breakdown v1.3 §2.11 step 5).
// FU-SY-6: the live constant moved with the mesh excision. The frozen snapshot
// in electron/v2/sync/oplog-shape.js is now the single source outbox-preflight
// itself reads, so this is still the LIVE list, not a copy.
const { LEGACY_SYNC_DENYLIST: NEVER_SYNC_TABLES } = require('../electron/v2/sync/oplog-shape.js');

const MIGRATION_0001 = '0001_team_platform_foundation.sql';
const MIGRATION_0002 = '0002_tenant_integrity_invitations.sql';
const MIGRATION_0003 = '0003_grants_policies_role_enforcement.sql';
const MIGRATION_0004 = '0004_sync_envelope_observations.sql';
const STREAM = [MIGRATION_0001, MIGRATION_0002, MIGRATION_0003, MIGRATION_0004];

const SQL_0004 = readPlatformMigration(MIGRATION_0004);

const id = (suffix) => `00000000-0000-4000-8000-${suffix.padStart(12, '0')}`;

const ORG_A = id('0000a1');
const ORG_B = id('0000b1');

const OWNER_A = id('0000a2'); // owner + evidence-writer device  => admin-writer
const MANAGER_A = id('0000a3'); // manager + evidence-writer device => writer, NOT admin
const VIEWER_A = id('0000a4'); // member with a plain (pull-only) device
const OUTSIDER_B = id('0000b2');

const DEV_OWNER_WRITER = id('000dd01');
const DEV_MANAGER_WRITER = id('000dd02');
const DEV_VIEWER_PLAIN = id('000dd03');
const DEV_B = id('000dd04');

const INSTALL_OWNER_WRITER = id('000ee01');
const INSTALL_MANAGER_WRITER = id('000ee02');
const INSTALL_VIEWER_PLAIN = id('000ee03');
const INSTALL_B = id('000ee04');

const SEED_SQL = `
INSERT INTO auth.users (id) VALUES
  ('${OWNER_A}'), ('${MANAGER_A}'), ('${VIEWER_A}'), ('${OUTSIDER_B}');

INSERT INTO public.orgs (id, name, owner_user_id) VALUES
  ('${ORG_A}', 'Org A', '${OWNER_A}'),
  ('${ORG_B}', 'Org B', '${OUTSIDER_B}');

INSERT INTO public.licenses (org_id, seats_total, devices_per_user) VALUES
  ('${ORG_A}', 10, 2),
  ('${ORG_B}', 10, 2);

INSERT INTO public.org_members (org_id, user_id, role, status, revoked_at) VALUES
  ('${ORG_A}', '${OWNER_A}', 'owner', 'active', NULL),
  ('${ORG_A}', '${MANAGER_A}', 'manager', 'active', NULL),
  ('${ORG_A}', '${VIEWER_A}', 'viewer', 'active', NULL),
  ('${ORG_B}', '${OUTSIDER_B}', 'owner', 'active', NULL);

INSERT INTO public.license_seats (org_id, user_id) VALUES
  ('${ORG_A}', '${OWNER_A}'),
  ('${ORG_A}', '${MANAGER_A}'),
  ('${ORG_A}', '${VIEWER_A}'),
  ('${ORG_B}', '${OUTSIDER_B}');

INSERT INTO public.devices
  (id, org_id, user_id, install_id, device_label, revoked_at, evidence_writer_at) VALUES
  ('${DEV_OWNER_WRITER}', '${ORG_A}', '${OWNER_A}', '${INSTALL_OWNER_WRITER}', 'admin-writer', NULL, now()),
  ('${DEV_MANAGER_WRITER}', '${ORG_A}', '${MANAGER_A}', '${INSTALL_MANAGER_WRITER}', 'manager-writer', NULL, now()),
  ('${DEV_VIEWER_PLAIN}', '${ORG_A}', '${VIEWER_A}', '${INSTALL_VIEWER_PLAIN}', 'viewer-pull-only', NULL, NULL),
  ('${DEV_B}', '${ORG_B}', '${OUTSIDER_B}', '${INSTALL_B}', 'org-b', NULL, now());
`;

const as = (userId, installId = null) => ({ role: 'authenticated', userId, installId });

const ADMIN_WRITER = as(OWNER_A, INSTALL_OWNER_WRITER);
const PLAIN_WRITER = as(MANAGER_A, INSTALL_MANAGER_WRITER);
const PULL_ONLY = as(VIEWER_A, INSTALL_VIEWER_PLAIN);

const CAPTURED_AT = '2026-07-31T00:10:00Z';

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

// A call to the ONLY write door. Note what is absent: there is no
// `p_origin_install_id`. Provenance is stamped from the device session, so a
// caller has no field in which to name a device (F1).
function publishCall(overrides = {}) {
  const args = {
    p_org_id: ORG_A,
    p_sync_id: id('000f0001'),
    p_dedup_key: cellKey(),
    p_capture_seq: 1,
    p_subject_kind: 'artist_account',
    p_subject_ref: 'instagram:max',
    p_metric_key: 'followers',
    p_period_kind: 'day',
    p_period_bucket: derivePeriodBucket(CAPTURED_AT),
    p_captured_at: CAPTURED_AT,
    p_received_at: '2026-07-31T00:10:05Z',
    p_collector_kind: 'dom_scrape',
    p_collector_id: 'scraper.instagram.v3',
    p_quality_kind: 'exact',
    p_sync_origin: 'device',
    p_local_rev: 1,
    p_value: 1234,
    p_value_kind: 'count',
    p_absent_reason: null,
    p_quality_claimed: 'exact',
    p_quality_detail: null,
    p_confidence: null,
    p_source_row_ref: null,
    p_superseded_by: null,
    p_sync_eligibility: 'eligible',
    ...overrides,
  };
  const names = Object.keys(args);
  return {
    sql: `SELECT public.publish_observation(${names
      .map((name, index) => `${name} => $${index + 1}`)
      .join(', ')}) AS id`,
    params: names.map((name) => args[name]),
  };
}

// A raw INSERT, used only to prove that the direct door is shut and that the
// row-level binding holds for a path that is not the gateway.
function directInsert(row = {}) {
  const values = {
    org_id: ORG_A,
    sync_id: id('000f0001'),
    dedup_key: cellKey(),
    capture_seq: 1,
    subject_kind: 'artist_account',
    subject_ref: 'instagram:max',
    metric_key: 'followers',
    period_kind: 'day',
    period_bucket: derivePeriodBucket(CAPTURED_AT),
    value: 1234,
    value_kind: 'count',
    captured_at: CAPTURED_AT,
    received_at: '2026-07-31T00:10:05Z',
    collector_kind: 'dom_scrape',
    collector_id: 'scraper.instagram.v3',
    quality_kind: 'exact',
    quality_claimed: 'exact',
    sync_origin: 'device',
    local_rev: 1,
    sync_eligibility: 'eligible',
    origin_install_id: INSTALL_OWNER_WRITER,
    ...row,
  };
  const columns = Object.keys(values);
  const placeholders = columns.map((_, index) => `$${index + 1}`);
  return {
    sql: `INSERT INTO public.observations (${columns.join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING id`,
    params: columns.map((column) => values[column]),
  };
}

let db;

// Set the request-scoped settings inside an ALREADY OPEN transaction, so a
// test that opens its own transaction (inRollback) can still reach the write
// gateway. `withRequest`/`probeAs` do this for themselves.
async function useSession(session) {
  await db.query('SELECT set_config($1, $2, true)', [
    'request.jwt.claims',
    JSON.stringify({ sub: session.userId }),
  ]);
  await db.query('SELECT set_config($1, $2, true)', ['app.install_id', session.installId]);
}

// Publish inside the caller's transaction, returning the new row id.
async function publishHere(overrides = {}) {
  const { sql, params } = publishCall(overrides);
  const row = await db.query(sql, params);
  return row.rows[0].id;
}

// Run one statement inside the caller's OPEN transaction under a savepoint, so
// a refusal does not poison everything after it.
let savepointCounter = 0;
async function attempt(fn) {
  const name = `sp_${(savepointCounter += 1)}`;
  await db.exec(`SAVEPOINT ${name}`);
  try {
    const value = await fn();
    await db.exec(`RELEASE SAVEPOINT ${name}`);
    return { ok: true, value, error: null };
  } catch (error) {
    await db.exec(`ROLLBACK TO SAVEPOINT ${name}`);
    await db.exec(`RELEASE SAVEPOINT ${name}`);
    return { ok: false, value: null, error };
  }
}

async function bootStream() {
  const fresh = await bootSupabaseLikeDatabase(STREAM, { grantsAfter: MIGRATION_0002 });
  return fresh;
}

test.before(async () => {
  db = await bootSupabaseLikeDatabase(STREAM, { grantsAfter: MIGRATION_0002 });
  await db.exec(SEED_SQL);
});

test.after(async () => {
  if (db) {
    await db.close();
  }
});

function denialLayer(error) {
  if (!error) return 'none';
  if (/permission denied for (table|schema|function|relation|column)/i.test(error.message)) return 'grant';
  if (/violates row-level security policy/i.test(error.message)) return 'policy';
  return `other:${error.message}`;
}

// Strip `--` line comments so prose is never mistaken for executable SQL.
function executableSql(sql) {
  return sql
    .split('\n')
    .map((line) => {
      const at = line.indexOf('--');
      return at === -1 ? line : line.slice(0, at);
    })
    .join('\n');
}

// ===========================================================================
// A. The migration replays, and its own fail-closed assertions hold
// ===========================================================================

test('0004 replays on top of 0001+0002+0003 and creates exactly one table', async () => {
  const created = await db.query(`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename = 'observations'
  `);
  assert.equal(created.rows.length, 1);
});

test('0004 is reapplicable: a second application of the same bytes succeeds', async () => {
  const fresh = await bootStream();
  await fresh.exec(SQL_0004);
  await fresh.exec(SQL_0004);
  await fresh.close();
});

test('0004 aborts fail-closed when 0003 has not been applied', async () => {
  const bare = await bootSupabaseLikeDatabase([MIGRATION_0001, MIGRATION_0002], {
    defaultGrants: false,
  });
  await assert.rejects(
    () => bare.exec(SQL_0004),
    /migration 0004 precondition failed/,
    'without 0003 the writer predicate cannot be expressed; the migration must refuse rather than degrade',
  );
  await bare.close();
});

// ===========================================================================
// B. ALIGN-1 identity — gate (b), schema half
// ===========================================================================

test('IDENTITY: the ratified CLOUD live-row rule is the PARTIAL unique index', async () => {
  const index = await db.query(`
    SELECT indexdef FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'observations' AND indexname = 'observations_live_cell'
  `);
  assert.equal(index.rows.length, 1, 'observations_live_cell must exist');

  const def = index.rows[0].indexdef;
  assert.match(def, /CREATE UNIQUE INDEX/);
  assert.match(def, /\(org_id, dedup_key\)/, 'ruling 3: cloud scope is (org_id, dedup_key)');
  assert.match(def, /WHERE \(superseded_by IS NULL\)/, 'partial — a FULL unique key makes supersession unrecordable');
});

test('IDENTITY: the schema stores what the pinned derivation mints, and computes nothing', async () => {
  const written = await inRollback(db, async () => {
    await useSession(ADMIN_WRITER);
    await publishHere();
    const row = await db.query('SELECT dedup_key FROM public.observations');
    return row.rows[0].dedup_key;
  });
  assert.equal(written, cellKey(), 'stored verbatim — opaque, never re-derived by the database');

  // And the schema has no way to derive a key of its own: no digest primitive
  // and no extension that would provide one. The two triggers this file adds
  // are refusal-only — neither assigns to any column, least of all identity.
  const executable = executableSql(SQL_0004);
  assert.equal(/\bdigest\s*\(/i.test(executable), false, 'no digest primitive is reachable from schema bytes');
  assert.equal(/CREATE\s+EXTENSION/i.test(executable), false, 'pgcrypto is not pulled in');
  assert.equal(/NEW\.[a-z_]+\s*:=/i.test(executable), false, 'no trigger assigns to any column');
});

test('IDENTITY: a key that is not a versioned obs<n>: digest is refused', async () => {
  for (const bad of ['not-a-key', 'obs1:short', `obs0:${'a'.repeat(64)}`, `OBS1:${'a'.repeat(64)}`]) {
    const { sql, params } = publishCall({ p_dedup_key: bad });
    const attemptResult = await probeAs(db, ADMIN_WRITER, sql, params);
    assert.equal(attemptResult.ok, false, `refused: ${bad}`);
    assert.match(attemptResult.error.message, /observations_dedup_key_shape/);
  }
});

test('IDENTITY: two live rows in one cell collide; a superseded one does not', async () => {
  await inRollback(db, async () => {
    await useSession(ADMIN_WRITER);
    const firstId = await publishHere();

    const collision = await attempt(() =>
      publishHere({ p_sync_id: id('000f0002'), p_capture_seq: 2 }),
    );
    assert.equal(collision.ok, false, 'exactly one LIVE row per evidence cell');
    assert.match(String(collision.error.message), /observations_live_cell/);

    // The §8.5 order: the subordinate arrives already pointing at the incumbent.
    const subordinate = await attempt(() =>
      publishHere({ p_sync_id: id('000f0003'), p_capture_seq: 2, p_superseded_by: firstId }),
    );
    assert.equal(subordinate.ok, true, 'superseded rows accumulate freely as append-only history');
  });
});

// ===========================================================================
// C. Register M2 — gate (b), "no envelope field assumes an unpinned branch"
// ===========================================================================

test('M2: source_row_ref is a bare nullable attribute — no default, no generation', async () => {
  const col = await db.query(`
    SELECT a.attnotnull AS not_null,
           pg_catalog.format_type(a.atttypid, a.atttypmod) AS col_type,
           pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS col_default,
           a.attgenerated AS generated
    FROM pg_catalog.pg_attribute a
    LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attrelid = 'public.observations'::regclass
      AND a.attname = 'source_row_ref' AND a.attnum > 0 AND NOT a.attisdropped
  `);
  assert.equal(col.rows.length, 1, 'Rider 1 keeps the locator as an attribute');
  assert.equal(col.rows[0].col_type, 'text');
  assert.equal(col.rows[0].not_null, false, 'NOT NULL would assert a derivation always exists');
  assert.equal(col.rows[0].col_default, null, 'a default would invent one');
  assert.equal(col.rows[0].generated, '');
});

test('M2: no index, unique key or constraint constrains source_row_ref', async () => {
  const indexed = await db.query(`
    SELECT i.indexrelid::regclass::text AS name
    FROM pg_catalog.pg_index i
    WHERE i.indrelid = 'public.observations'::regclass
      AND (SELECT a.attnum FROM pg_catalog.pg_attribute a
           WHERE a.attrelid = i.indrelid AND a.attname = 'source_row_ref') = ANY (i.indkey::int[])
  `);
  assert.deepEqual(indexed.rows, [], 'an index would settle whether two captures share a locator');

  const constraints = await db.query(`
    SELECT conname, pg_get_constraintdef(oid) AS def
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.observations'::regclass
  `);
  const touching = constraints.rows.filter((row) => row.def.includes('source_row_ref'));
  assert.deepEqual(touching, [], 'no constraint of any class may reference the locator');
});

test('F6: a CHECK (source_row_ref IS NULL) variant ABORTS the migration on reapplication', async () => {
  // The round-1 assertion looked only at indexes, so this constraint — which
  // settles M2 by asserting a non-import row may never carry a locator — would
  // have survived a reapplication silently.
  const fresh = await bootStream();
  await fresh.exec(
    `ALTER TABLE public.observations
       ADD CONSTRAINT observations_source_row_ref_null CHECK (source_row_ref IS NULL)`,
  );
  await assert.rejects(
    () => fresh.exec(SQL_0004),
    /constraint observations_source_row_ref_null .* involves source_row_ref/s,
    'register M2 must not be settled by a constraint of any class',
  );
  await fresh.close();
});

// The auditor's round-3 wrapper repro, verbatim: a whole-row CHECK whose
// function body settles M2. The catalog shows `conkey = {0}` and
// `CHECK (m2_probe(observations.*))` — the identifier appears in neither, so
// both round-2 checks miss it.
const M2_WRAPPER_SQL = `
CREATE FUNCTION public.m2_probe(public.observations)
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=''
AS 'SELECT ($1).source_row_ref IS NULL';
`;

test('R3: the wrapper repro is genuinely invisible to the round-2 checks', async () => {
  const fresh = await bootStream();
  await fresh.exec(M2_WRAPPER_SQL);
  await fresh.exec(
    `ALTER TABLE public.observations
       ADD CONSTRAINT hidden_m2 CHECK (public.m2_probe(observations))`,
  );
  const shown = await fresh.query(`
    SELECT conkey::text AS conkey, pg_get_constraintdef(oid) AS def
    FROM pg_constraint
    WHERE conrelid = 'public.observations'::regclass AND conname = 'hidden_m2'
  `);
  assert.equal(shown.rows[0].conkey, '{0}', 'the whole-row reference is attnum 0');
  assert.equal(
    shown.rows[0].def.includes('source_row_ref'),
    false,
    'the repro must actually be invisible, or the regression proves nothing',
  );
  await fresh.close();
});

test('R3: a whole-row CHECK wrapper ABORTS the migration on reapplication', async () => {
  const fresh = await bootStream();
  await fresh.exec(M2_WRAPPER_SQL);
  await fresh.exec(
    `ALTER TABLE public.observations
       ADD CONSTRAINT hidden_m2 CHECK (public.m2_probe(observations))`,
  );
  await assert.rejects(
    () => fresh.exec(SQL_0004),
    /constraint hidden_m2 .* references the WHOLE ROW \(conkey contains attnum 0\)/s,
    'a whole-row constraint can settle register M2 without ever naming the locator',
  );
  await fresh.close();
});

test('R3: a whole-row wrapper reached through an INDEX aborts too — the body is scanned', async () => {
  // No conkey exists for an index, so this one is caught only by the
  // one-level-deep pg_proc.prosrc scan.
  const fresh = await bootStream();
  await fresh.exec(M2_WRAPPER_SQL);
  await fresh.exec(
    `CREATE INDEX observations_hidden_m2_idx
       ON public.observations ((public.m2_probe(observations.*)))`,
  );
  await assert.rejects(
    () => fresh.exec(SQL_0004),
    /is referenced by a constraint or index on public\.observations and its body names source_row_ref/,
    'the locator may not be settled behind a function wrapper',
  );
  await fresh.close();
});

test('R3: the one-level bound is STATED, not silently assumed', () => {
  // House convention: a static guard names its own reach. Nested indirection is
  // out of scope and the migration says so at the assertion itself.
  assert.match(SQL_0004, /HONEST BOUND[\s\S]{0,400}ONE LEVEL DEEP/);
  assert.match(SQL_0004, /this scan is one level deep — see the header/);
});

test('M2: BOTH branches behave identically — the locator never moves a row\'s cell', async () => {
  // Shared-locator branch and distinct-locator branch, run against the same
  // live cell. Under Option A both collide, which is what "assumes neither
  // branch as settled" means operationally.
  for (const [label, first, second] of [
    ['shared locator', 'file:abc#row:12', 'file:abc#row:12'],
    ['distinct locators', 'file:abc#row:12', 'file:def#row:99'],
    ['absent locator', null, null],
  ]) {
    await inRollback(db, async () => {
      await useSession(ADMIN_WRITER);
      await publishHere({ p_source_row_ref: first });
      const collision = await attempt(() =>
        publishHere({ p_sync_id: id('000f0004'), p_capture_seq: 2, p_source_row_ref: second }),
      );
      assert.equal(collision.ok, false, label);
      assert.match(String(collision.error.message), /observations_live_cell/, label);
    });
  }
});

// ===========================================================================
// D. Rider 4 — period_bucket derives from captured_at
// ===========================================================================

test('RIDER 4: captured_day_utc is GENERATED from captured_at and cannot be written', async () => {
  const generated = await db.query(`
    SELECT a.attgenerated AS generated, pg_get_expr(d.adbin, d.adrelid) AS expr
    FROM pg_catalog.pg_attribute a
    LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attrelid = 'public.observations'::regclass AND a.attname = 'captured_day_utc'
  `);
  assert.equal(generated.rows.length, 1);
  assert.notEqual(generated.rows[0].generated, '', 'must be a generated column');
  assert.match(generated.rows[0].expr, /captured_at/);

  const attemptResult = await probeAs(
    db,
    { role: null },
    `INSERT INTO public.observations (org_id, captured_day_utc) VALUES ($1, $2)`,
    [ORG_A, '2026-07-30'],
  );
  assert.equal(attemptResult.ok, false);
  assert.match(
    attemptResult.error.message,
    /generated column|non-DEFAULT value/i,
    'a publisher cannot write the derived day at all',
  );
});

test('RIDER 4: the derived day is the UTC day, and matches the module\'s derivation', async () => {
  const day = await inRollback(db, async () => {
    await useSession(ADMIN_WRITER);
    const rowId = await publishHere();
    const row = await db.query('SELECT captured_day_utc FROM public.observations WHERE id = $1', [rowId]);
    return row.rows[0].captured_day_utc;
  });
  const asText = day instanceof Date ? day.toISOString().slice(0, 10) : String(day).slice(0, 10);
  assert.equal(asText, derivePeriodBucket(CAPTURED_AT));
  assert.equal(asText, '2026-07-31');
});

test('RIDER 4: a described-period bucket (yesterday) is REFUSED for a capture past midnight', async () => {
  // Rider 4's own worked case: incumbent captured 2026-07-30T23:50Z, a backfill
  // of that day's figure arriving 2026-07-31T00:10Z. Under Option A the bucket
  // is the CAPTURE day; a row asserting the described day is rejected.
  const { sql, params } = publishCall({ p_period_bucket: '2026-07-30' });
  const attemptResult = await probeAs(db, ADMIN_WRITER, sql, params);
  assert.equal(attemptResult.ok, false);
  assert.match(attemptResult.error.message, /observations_period_bucket_is_capture_day/);
});

test('RIDER 4: a non-day-shaped bucket is left unconstrained — no vocabulary is invented', async () => {
  const ok = await inRollback(db, async () => {
    await useSession(ADMIN_WRITER);
    const rowId = await publishHere({
      p_period_kind: 'week',
      p_period_bucket: '2026-W31',
      p_dedup_key: cellKey({ period_kind: 'week', period_bucket: '2026-W31' }),
    });
    return rowId;
  });
  assert.ok(ok, '§2.6 pins no period_kind vocabulary; a week label gets no invented derivation');
});

test('F5: a plus-one-day generation variant ABORTS the migration on reapplication', async () => {
  // Round 1 asserted only that captured_day_utc was generated by SOMETHING, so
  // a day-shifted derivation would have been accepted and Rider 4 would have
  // been silently inverted.
  const fresh = await bootStream();
  await fresh.exec(`
    ALTER TABLE public.observations DROP COLUMN captured_day_utc;
    ALTER TABLE public.observations
      ADD COLUMN captured_day_utc date
      GENERATED ALWAYS AS (((captured_at AT TIME ZONE 'UTC') + interval '1 day')::date) STORED;
  `);
  await assert.rejects(
    () => fresh.exec(SQL_0004),
    /captured_day_utc must be generated as \(captured_at AT TIME ZONE 'UTC'\)::date exactly/,
    'the expression itself is asserted, not merely the fact of generation',
  );
  await fresh.close();
});

// ===========================================================================
// E. Writer eligibility and sink-stamped provenance — gate (c) + F1
// ===========================================================================

test('F1: no client role holds a direct INSERT privilege — the gateway is the only door', async () => {
  const privileges = await db.query(`
    SELECT grantee, privilege_type FROM information_schema.table_privileges
    WHERE table_schema = 'public' AND table_name = 'observations'
      AND grantee IN ('authenticated', 'anon')
    ORDER BY grantee, privilege_type
  `);
  assert.deepEqual(
    privileges.rows.map((row) => `${row.grantee}:${row.privilege_type}`),
    ['authenticated:SELECT'],
    'SELECT only at table level; UPDATE is column-scoped and INSERT/DELETE belong to nobody',
  );

  const { sql, params } = directInsert();
  const direct = await probeAs(db, ADMIN_WRITER, sql, params);
  assert.equal(direct.ok, false, 'even the admin-writer may not INSERT directly');
  assert.equal(denialLayer(direct.error), 'grant', 'the direct door is shut at the PRIVILEGE layer');
});

test('F1: the gateway exposes no origin_install_id argument and stamps it from the session', async () => {
  const signature = await db.query(`
    SELECT pg_get_function_arguments(p.oid) AS args
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'publish_observation'
  `);
  assert.equal(signature.rows.length, 1, 'exactly one write gateway');
  assert.equal(
    /origin_install_id/.test(signature.rows[0].args),
    false,
    'a payload has no field in which to name a device',
  );

  const stamped = await inRollback(db, async () => {
    await useSession(PLAIN_WRITER);
    const rowId = await publishHere();
    const row = await db.query('SELECT origin_install_id FROM public.observations WHERE id = $1', [rowId]);
    return row.rows[0].origin_install_id;
  });
  assert.equal(stamped, INSTALL_MANAGER_WRITER, 'the stored device is the session device, not a submitted one');
});

test('F1: a row whose origin_install_id is not the session device is REFUSED', async () => {
  // The auditor's repro, run against the only path that can still submit the
  // column at all (a privileged direct INSERT): the row-level guard refuses,
  // so the binding is a property of the TABLE, not of one function.
  await inRollback(db, async () => {
    await useSession(ADMIN_WRITER);
    const mismatched = await attempt(() => {
      const { sql, params } = directInsert({ origin_install_id: INSTALL_MANAGER_WRITER });
      return db.query(sql, params);
    });
    assert.equal(mismatched.ok, false);
    assert.match(
      String(mismatched.error.message),
      /origin_install_id .* is not the authorized device context of this session/,
    );

    const bound = await attempt(() => {
      const { sql, params } = directInsert({ origin_install_id: INSTALL_OWNER_WRITER });
      return db.query(sql, params);
    });
    assert.equal(bound.ok, true, 'the matching device context is accepted');
  });
});

test('ELIGIBILITY: a pull-only device cannot publish ANY observation', async () => {
  const { sql, params } = publishCall();
  const attemptResult = await probeAs(db, PULL_ONLY, sql, params);
  assert.equal(attemptResult.ok, false);
  assert.match(
    attemptResult.error.message,
    /not an evidence writer/,
    'no evidence_writer_at ⇒ never enqueue or publish',
  );
});

test('ELIGIBILITY: an evidence writer that is NOT an admin may publish api / dom_scrape', async () => {
  for (const kind of ['api', 'dom_scrape']) {
    const { sql, params } = publishCall({
      p_collector_kind: kind,
      p_dedup_key: cellKey({ collector_id: `collector.${kind}` }),
      p_collector_id: `collector.${kind}`,
    });
    const attemptResult = await probeAs(db, PLAIN_WRITER, sql, params);
    assert.equal(attemptResult.ok, true, `${kind}: ${attemptResult.error && attemptResult.error.message}`);
  }
});

test('ELIGIBILITY: only the admin-writer may publish CSV or manual observations', async () => {
  for (const kind of ['csv_export', 'manual']) {
    const build = (extra) =>
      publishCall({
        p_collector_kind: kind,
        p_quality_kind: kind === 'manual' ? 'manual' : 'exact',
        p_quality_claimed: kind === 'manual' ? 'manual' : 'exact',
        p_dedup_key: cellKey({ collector_id: `collector.${kind}` }),
        p_collector_id: `collector.${kind}`,
        ...extra,
      });

    const deniedCall = build({});
    const denied = await probeAs(db, PLAIN_WRITER, deniedCall.sql, deniedCall.params);
    assert.equal(denied.ok, false, `${kind} must be refused for a non-admin writer`);
    assert.match(denied.error.message, /only the designated admin-writer device may publish declared evidence/);

    const allowedCall = build({});
    const allowed = await probeAs(db, ADMIN_WRITER, allowedCall.sql, allowedCall.params);
    assert.equal(allowed.ok, true, `${kind} admin-writer: ${allowed.error && allowed.error.message}`);
  }
});

test('F1: a non-admin writer cannot launder declared evidence by naming a different kind', async () => {
  // The auditor's repro: the manager labels a CSV import `api`. Round 1 read the
  // submitted label and accepted it. The quality vocabulary is the tell this
  // schema actually has, and it now routes the row into the admin gate — and the
  // mismatch is refused outright even for the admin-writer.
  const laundered = publishCall({
    p_collector_kind: 'api',
    p_quality_kind: 'manual',
    p_quality_claimed: 'manual',
    p_dedup_key: cellKey({ collector_id: 'collector.import' }),
    p_collector_id: 'collector.import',
  });

  const asManager = await probeAs(db, PLAIN_WRITER, laundered.sql, laundered.params);
  assert.equal(asManager.ok, false, 'the manual quality tell is declared evidence whatever the label says');
  assert.match(asManager.error.message, /only the designated admin-writer device may publish declared evidence/);

  const asAdmin = await probeAs(db, ADMIN_WRITER, laundered.sql, laundered.params);
  assert.equal(asAdmin.ok, false, 'and the mismatch itself is refused, so the label cannot be laundered at all');
  assert.match(asAdmin.error.message, /observations_manual_quality_is_declared/);

  // Naming the honest kind is what actually works, and only for the admin.
  const honest = publishCall({
    p_collector_kind: 'csv_export',
    p_quality_kind: 'manual',
    p_quality_claimed: 'manual',
    p_dedup_key: cellKey({ collector_id: 'collector.import' }),
    p_collector_id: 'collector.import',
  });
  const honestManager = await probeAs(db, PLAIN_WRITER, honest.sql, honest.params);
  assert.equal(honestManager.ok, false);
  const honestAdmin = await probeAs(db, ADMIN_WRITER, honest.sql, honest.params);
  assert.equal(honestAdmin.ok, true, honestAdmin.error && honestAdmin.error.message);
});

test('ELIGIBILITY: the admin-writer predicate needs BOTH halves, proven independently', async () => {
  // Half 1 removed: the owner's device loses its writer flag -> CSV refused
  // even though the role is still owner.
  await inRollback(db, async () => {
    await db.query('UPDATE public.devices SET evidence_writer_at = NULL WHERE id = $1', [DEV_OWNER_WRITER]);
    await useSession(ADMIN_WRITER);
    const attemptResult = await attempt(() => publishHere({ p_collector_kind: 'csv_export' }));
    assert.equal(attemptResult.ok, false, 'owner role without the writer flag is not an admin-writer');
  });

  // Half 2 removed: the flagged device's member is demoted to manager -> CSV
  // refused, with no token change.
  await inRollback(db, async () => {
    await db.query('UPDATE public.org_members SET role = $1 WHERE org_id = $2 AND user_id = $3', [
      'manager',
      ORG_A,
      OWNER_A,
    ]);
    await useSession(ADMIN_WRITER);
    const attemptResult = await attempt(() => publishHere({ p_collector_kind: 'csv_export' }));
    assert.equal(attemptResult.ok, false, 'writer flag without the admin role is not an admin-writer');
    assert.match(
      String(attemptResult.error.message),
      /only the designated admin-writer device may publish declared evidence/,
    );
  });
});

test('ELIGIBILITY: authority is DB state — a lying JWT claim buys nothing', async () => {
  const { sql, params } = publishCall({ p_collector_kind: 'csv_export' });
  const attemptResult = await probeAs(
    db,
    {
      role: 'authenticated',
      userId: VIEWER_A,
      installId: INSTALL_VIEWER_PLAIN,
      jwtClaims: { sub: VIEWER_A, role: 'owner', is_evidence_writer: true },
    },
    sql,
    params,
  );
  assert.equal(attemptResult.ok, false);
  assert.match(attemptResult.error.message, /not an evidence writer/);
});

test('ELIGIBILITY: without the app.install_id GUC no client write can satisfy the predicate', async () => {
  const { sql, params } = publishCall();
  const attemptResult = await probeAs(db, as(OWNER_A), sql, params);
  assert.equal(attemptResult.ok, false, 'the device session is the §D gate — fail-closed by construction');
  assert.match(attemptResult.error.message, /no authorized device session/);
});

test('ELIGIBILITY: anon is denied at the GRANT layer, before any policy runs', async () => {
  const read = await probeAs(db, { role: 'anon', userId: null }, 'SELECT * FROM public.observations');
  assert.equal(read.ok, false);
  assert.equal(denialLayer(read.error), 'grant');

  const { sql, params } = publishCall();
  const write = await probeAs(db, { role: 'anon', userId: null }, sql, params);
  assert.equal(write.ok, false);
  assert.equal(denialLayer(write.error), 'grant', 'anon cannot even reach the gateway');
});

test('ELIGIBILITY: a member of another org sees nothing and writes nothing', async () => {
  const read = await probeAs(db, as(OUTSIDER_B, INSTALL_B), 'SELECT * FROM public.observations WHERE org_id = $1', [ORG_A]);
  assert.equal(read.ok, true);
  assert.equal(read.rowCount, 0, 'cross-org reads return the empty set, not a denial');

  const { sql, params } = publishCall();
  const write = await probeAs(db, as(OUTSIDER_B, INSTALL_B), sql, params);
  assert.equal(write.ok, false);
  assert.match(write.error.message, /not an entitled member of this org/);
});

test('APPEND-ONLY: value and provenance carry no UPDATE privilege; DELETE none at all', async () => {
  await withRequest(db, ADMIN_WRITER, async () => {
    const liveId = await publishHere();

    const immutable = {
      value: 9999,
      captured_at: '2026-07-31T00:10:00Z',
      collector_kind: 'api',
      dedup_key: cellKey({ metric: 'plays' }),
      source_row_ref: 'file:abc#row:12',
      origin_install_id: INSTALL_MANAGER_WRITER,
    };
    for (const [column, replacement] of Object.entries(immutable)) {
      const result = await attempt(() =>
        db.query(`UPDATE public.observations SET ${column} = $1 WHERE id = $2`, [replacement, liveId]),
      );
      assert.equal(result.ok, false, `${column} must be immutable`);
      assert.equal(denialLayer(result.error), 'grant', `${column} denial is a privilege denial`);
    }

    const del = await attempt(() => db.query('DELETE FROM public.observations WHERE id = $1', [liveId]));
    assert.equal(del.ok, false);
    assert.equal(denialLayer(del.error), 'grant', 'row deletion is unsanctioned (042 doctrine)');
  });
});

test('APPEND-ONLY: the permitted envelope mutations ARE granted', async () => {
  const grants = await db.query(`
    SELECT column_name FROM information_schema.column_privileges
    WHERE table_schema = 'public' AND table_name = 'observations'
      AND grantee = 'authenticated' AND privilege_type = 'UPDATE'
    ORDER BY column_name
  `);
  assert.deepEqual(
    grants.rows.map((row) => row.column_name),
    ['deleted_at', 'superseded_by', 'sync_eligibility', 'sync_updated_at'],
    'supersession + sync envelope only — 042 names exactly these permitted mutations',
  );
});

test('ELIGIBILITY: a local_only row can never exist in the cloud mirror', async () => {
  const { sql, params } = publishCall({ p_sync_eligibility: 'local_only' });
  const attemptResult = await probeAs(db, ADMIN_WRITER, sql, params);
  assert.equal(attemptResult.ok, false);
  assert.match(attemptResult.error.message, /observations_sync_eligibility_published/);
});

// ===========================================================================
// F. The sync denylist, read from the live constant
// ===========================================================================

test('DENYLIST: not one denylisted table, view or column exists in the cloud schema', async () => {
  const denied = Object.keys(NEVER_SYNC_TABLES);
  assert.ok(denied.length >= 10, 'the live constant must actually carry the list');
  assert.ok(denied.includes('accounts') && denied.includes('account_platforms'), 'F20 headline entries');

  const present = await db.query(
    `SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = ANY($1)`,
    [denied],
  );
  assert.deepEqual(present.rows, [], 'the existing sync denylist is preserved without exceptions');

  const executable = executableSql(SQL_0004);
  for (const name of denied) {
    assert.equal(
      new RegExp(`\\b${name}\\b`).test(executable),
      false,
      `0004 must not name the denylisted table ${name} in executable SQL`,
    );
  }
});

// ===========================================================================
// G. §2.10 envelope shape — D3, D1 and the F3 identity inputs
// ===========================================================================

test('D3: local_rev and server_rev are two distinct columns and no shared rev exists', async () => {
  const columns = await db.query(`
    SELECT column_name, is_nullable, column_default
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'observations'
      AND column_name IN ('rev', 'local_rev', 'server_rev')
    ORDER BY column_name
  `);
  const names = columns.rows.map((row) => row.column_name);
  assert.deepEqual(names, ['local_rev', 'server_rev']);
  assert.equal(columns.rows.find((row) => row.column_name === 'rev'), undefined);
});

test('D1: server_rev has no default and no sequence; the only triggers are refusal guards', async () => {
  const col = await db.query(`
    SELECT column_default, is_nullable FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'observations' AND column_name = 'server_rev'
  `);
  assert.equal(col.rows[0].column_default, null, 'a local counter as a pull cursor IS the D1 defect');
  assert.equal(col.rows[0].is_nullable, 'YES');

  const triggers = await db.query(`
    SELECT tgname FROM pg_trigger
    WHERE tgrelid = 'public.observations'::regclass AND NOT tgisinternal
    ORDER BY tgname
  `);
  assert.deepEqual(
    triggers.rows.map((row) => row.tgname),
    ['observations_insert_guard', 'observations_supersession_guard'],
    'exactly the two round-2 write guards, and nothing that could allocate a revision',
  );

  // Refusal-only: neither body assigns to a column, so no clock or counter can
  // be invented by a trigger.
  const bodies = await db.query(`
    SELECT p.proname, p.prosrc
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'sync_authz'
      AND p.proname IN ('observations_insert_guard', 'observations_supersession_guard')
  `);
  assert.equal(bodies.rows.length, 2);
  for (const row of bodies.rows) {
    assert.equal(/NEW\.[a-z_]+\s*:=/i.test(row.prosrc), false, `${row.proname} assigns to no column`);
  }
});

test('F3: every ALIGN-1 Option A identity input is NOT NULL', async () => {
  const required = [
    'subject_kind',
    'subject_ref',
    'metric_key',
    'period_kind',
    'period_bucket',
    'collector_id',
  ];
  const columns = await db.query(
    `SELECT column_name, is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'observations' AND column_name = ANY($1)
      ORDER BY column_name`,
    [required],
  );
  assert.deepEqual(columns.rows.map((row) => row.column_name), [...required].sort());
  for (const row of columns.rows) {
    assert.equal(row.is_nullable, 'NO', `${row.column_name} is a digest input and must be required`);
  }
});

test('F3: an insert that omits a digest input is REFUSED', async () => {
  for (const [argument, column] of [
    ['p_period_bucket', 'period_bucket'],
    ['p_period_kind', 'period_kind'],
    ['p_collector_id', 'collector_id'],
    ['p_subject_kind', 'subject_kind'],
    ['p_subject_ref', 'subject_ref'],
    ['p_metric_key', 'metric_key'],
  ]) {
    const { sql, params } = publishCall({ [argument]: null });
    const attemptResult = await probeAs(db, ADMIN_WRITER, sql, params);
    assert.equal(attemptResult.ok, false, `${column} must be required`);
    assert.match(attemptResult.error.message, new RegExp(`null value in column "${column}"`, 'i'));
  }
});

test('ENVELOPE: §2.10\'s columns are all present, and non-writer rows could carry them', async () => {
  const required = [
    'sync_id',
    'org_id',
    'sync_updated_at',
    'deleted_at',
    'local_rev',
    'server_rev',
    'sync_origin',
    'sync_eligibility',
  ];
  const columns = await db.query(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'observations' AND column_name = ANY($1)`,
    [required],
  );
  assert.deepEqual(columns.rows.map((row) => row.column_name).sort(), [...required].sort());
});

test('ENVELOPE: one cloud row per device-minted sync_id per org', async () => {
  await inRollback(db, async () => {
    await useSession(ADMIN_WRITER);
    await publishHere();
    const replay = await attempt(() =>
      publishHere({ p_dedup_key: cellKey({ metric: 'plays' }), p_capture_seq: 1 }),
    );
    assert.equal(replay.ok, false);
    assert.match(
      String(replay.error.message),
      /observations_sync_id_uniq/,
      'the replay guard is an equality lookup, not a scan',
    );
  });
});

// ===========================================================================
// H. F2 — supersession is monotonic
// ===========================================================================

test('F2: the four-update resurrection sequence fails at its FIRST illegal step', async () => {
  await withRequest(db, ADMIN_WRITER, async () => {
    // Cell 2 gets three rows: one live (X) and two already-subordinate (Y, Z).
    const keyTwo = cellKey({ metric: 'plays' });
    const keyThree = cellKey({ metric: 'saves' });

    const rowX = await publishHere({ p_sync_id: id('000fa001'), p_dedup_key: keyTwo, p_metric_key: 'plays' });
    const rowY = await publishHere({
      p_sync_id: id('000fa002'),
      p_dedup_key: keyTwo,
      p_metric_key: 'plays',
      p_capture_seq: 2,
      p_superseded_by: rowX,
    });
    const rowZ = await publishHere({
      p_sync_id: id('000fa003'),
      p_dedup_key: keyTwo,
      p_metric_key: 'plays',
      p_capture_seq: 3,
      p_superseded_by: rowX,
    });
    const rowW = await publishHere({ p_sync_id: id('000fa004'), p_dedup_key: keyThree, p_metric_key: 'saves' });

    const setSupersededBy = (target, value) =>
      attempt(() =>
        db.query('UPDATE public.observations SET superseded_by = $1 WHERE id = $2', [value, target]),
      );

    // u1 — LEGAL: a live row is superseded forward inside its own cell.
    const u1 = await setSupersededBy(rowX, rowY);
    assert.equal(u1.ok, true, u1.error && String(u1.error.message));

    // u2 — the auditor's resurrection: NOT NULL -> NULL. First illegal step.
    // Still illegal under the R1 rule: X is a SETTLED incumbent — both Y and Z
    // were superseded by it — so it is not the freshly published subordinate of
    // §8.5 step 3(c) and clearing it resurrects rather than promotes.
    const u2 = await setSupersededBy(rowX, null);
    assert.equal(u2.ok, false, 'a superseded row may not be resurrected into the live cell');
    assert.match(String(u2.error.message), /forward-only: clearing superseded_by/);
    assert.match(String(u2.error.message), /other row\(s\) were already superseded by it/);

    // u3 — re-pointing a settled link.
    const u3 = await setSupersededBy(rowX, rowZ);
    assert.equal(u3.ok, false, 'a settled supersession link may not be re-pointed');
    assert.match(String(u3.error.message), /forward-only: superseded_by is already settled/);

    // u4 — and the cross-cell link is refused as well.
    const u4 = await setSupersededBy(rowX, rowW);
    assert.equal(u4.ok, false);
    assert.match(String(u4.error.message), /forward-only: superseded_by is already settled/);

    const settled = await db.query('SELECT superseded_by FROM public.observations WHERE id = $1', [rowX]);
    assert.equal(settled.rows[0].superseded_by, rowY, 'the first legal transition is the one that stands');
  });
});

test('F2: supersession may not link rows of different cells, on UPDATE or on INSERT', async () => {
  await withRequest(db, ADMIN_WRITER, async () => {
    const keyTwo = cellKey({ metric: 'plays' });
    const live = await publishHere({ p_sync_id: id('000fb001') });
    const otherCell = await publishHere({
      p_sync_id: id('000fb002'),
      p_dedup_key: keyTwo,
      p_metric_key: 'plays',
    });

    const crossUpdate = await attempt(() =>
      db.query('UPDATE public.observations SET superseded_by = $1 WHERE id = $2', [otherCell, live]),
    );
    assert.equal(crossUpdate.ok, false);
    assert.match(String(crossUpdate.error.message), /SAME evidence cell/);

    const crossInsert = await attempt(() =>
      publishHere({ p_sync_id: id('000fb003'), p_capture_seq: 2, p_superseded_by: otherCell }),
    );
    assert.equal(crossInsert.ok, false, 'the same rule holds on the way in');
    assert.match(String(crossInsert.error.message), /SAME evidence cell/);
  });
});

test('R1: the canonical §8.5 three-statement promotion succeeds END-TO-END', async () => {
  // Contract §8.5 step 3, verbatim: (a) INSERT the new row with
  // superseded_by = live.id; (b) UPDATE live SET superseded_by = new.id;
  // (c) UPDATE new SET superseded_by = NULL. Round 2 refused step (c) and left
  // the cell with NO live row at all — the auditor's BLOCKER repro.
  await withRequest(db, ADMIN_WRITER, async () => {
    const rowX = await publishHere({ p_sync_id: id('000fc001') });

    // (a) the incoming row arrives SUBORDINATE, so the partial index still
    //     sees exactly one live row.
    const rowY = await publishHere({
      p_sync_id: id('000fc002'),
      p_capture_seq: 2,
      p_superseded_by: rowX,
    });

    // (b) the incumbent is pointed at its successor. The cell is now a
    //     transient 2-cycle with no live row.
    const stepB = await attempt(() =>
      db.query('UPDATE public.observations SET superseded_by = $1 WHERE id = $2', [rowY, rowX]),
    );
    assert.equal(stepB.ok, true, stepB.error && String(stepB.error.message));

    const midway = await db.query(
      'SELECT count(*)::int AS live FROM public.observations WHERE superseded_by IS NULL AND dedup_key = $1',
      [cellKey()],
    );
    assert.equal(midway.rows[0].live, 0, 'the 2-cycle is the transient state step (c) exists to break');

    // (c) the promoted row is cleared — the statement round 2 made impossible.
    const stepC = await attempt(() =>
      db.query('UPDATE public.observations SET superseded_by = NULL WHERE id = $1', [rowY]),
    );
    assert.equal(
      stepC.ok,
      true,
      `§8.5 step 3(c) must be legal: ${stepC.error && String(stepC.error.message)}`,
    );

    const settled = await db.query(
      'SELECT id, superseded_by FROM public.observations WHERE dedup_key = $1 ORDER BY capture_seq',
      [cellKey()],
    );
    assert.deepEqual(
      settled.rows.map((row) => [row.id, row.superseded_by]),
      [[rowX, rowY], [rowY, null]],
      'the promotion leaves Y the SOLE live row and X superseded by it',
    );
  });
});

test('R1: clearing superseded_by without the reciprocal link is REFUSED', async () => {
  await withRequest(db, ADMIN_WRITER, async () => {
    const rowX = await publishHere({ p_sync_id: id('000fd001') });
    const rowY = await publishHere({
      p_sync_id: id('000fd002'),
      p_capture_seq: 2,
      p_superseded_by: rowX,
    });

    // Step (b) has NOT run: X is live and points at nothing, so Y's link is a
    // settled subordination, not the transient half of a promotion.
    const cleared = await attempt(() =>
      db.query('UPDATE public.observations SET superseded_by = NULL WHERE id = $1', [rowY]),
    );
    assert.equal(cleared.ok, false, 'a subordinate may not promote itself while the incumbent is live');
    assert.match(String(cleared.error.message), /forward-only: clearing superseded_by/);
    assert.match(String(cleared.error.message), /points back at this one/);

    const unchanged = await db.query('SELECT superseded_by FROM public.observations WHERE id = $1', [rowY]);
    assert.equal(unchanged.rows[0].superseded_by, rowX);
  });
});

test('R2: deleted_at is monotonic — a stamped tombstone may not be cleared or rewritten', async () => {
  await withRequest(db, ADMIN_WRITER, async () => {
    const rowId = await publishHere({ p_sync_id: id('000fe001') });

    // The first stamp is the sanctioned soft delete and still works.
    const stamp = await attempt(() =>
      db.query('UPDATE public.observations SET deleted_at = $1 WHERE id = $2', [
        '2026-08-03T13:00:00Z',
        rowId,
      ]),
    );
    assert.equal(stamp.ok, true, stamp.error && String(stamp.error.message));

    // The auditor's repro: clearing it resurrects an append-only row.
    const cleared = await attempt(() =>
      db.query('UPDATE public.observations SET deleted_at = NULL WHERE id = $1', [rowId]),
    );
    assert.equal(cleared.ok, false, 'clearing a tombstone resurrects the row through the envelope');
    assert.match(String(cleared.error.message), /deleted_at is monotonic/);

    // And re-stamping it rewrites append-only history, which is the same defect.
    const restamped = await attempt(() =>
      db.query('UPDATE public.observations SET deleted_at = $1 WHERE id = $2', [
        '2026-08-04T09:00:00Z',
        rowId,
      ]),
    );
    assert.equal(restamped.ok, false, 'a tombstone instant may not be moved');
    assert.match(String(restamped.error.message), /deleted_at is monotonic/);

    const held = await db.query('SELECT deleted_at FROM public.observations WHERE id = $1', [rowId]);
    assert.notEqual(held.rows[0].deleted_at, null, 'the first stamped instant is the one that stands');
  });
});

// ===========================================================================
// H2. 2.10-F1 — tombstone immutability dominates the R1 legal-promotion
// branch's early return, and no return path may bypass it
// ===========================================================================

test('2.10-F1: a combined promotion-clear + tombstone-clear statement is REFUSED', async () => {
  // The auditor's reproduction, verbatim (up to naming): same-cell rows X
  // (capture_seq=1, live) and Y (capture_seq=2, superseded_by=X). Round 3
  // checked deleted_at immutability AFTER the R1 legal-promotion branch's own
  // early `RETURN NEW`, so a single UPDATE statement combining a legal
  // promotion-clearing write (superseded_by = NULL, satisfying the R1
  // reciprocal-link condition) with an illegal tombstone clear
  // (deleted_at = NULL) reached that early return and never hit the
  // immutability check.
  await withRequest(db, ADMIN_WRITER, async () => {
    const keyFour = cellKey({ metric: 'tombstone_immutability_dominance' });
    const rowX = await publishHere({
      p_sync_id: id('000ff001'),
      p_dedup_key: keyFour,
      p_metric_key: 'tombstone_immutability_dominance',
    });
    const rowY = await publishHere({
      p_sync_id: id('000ff002'),
      p_dedup_key: keyFour,
      p_metric_key: 'tombstone_immutability_dominance',
      p_capture_seq: 2,
      p_superseded_by: rowX,
    });

    // (1) UPDATE ... SET deleted_at = '2026-08-03T13:00:00Z' WHERE capture_seq = 2 (Y).
    const stamp = await attempt(() =>
      db.query('UPDATE public.observations SET deleted_at = $1 WHERE id = $2', [
        '2026-08-03T13:00:00Z',
        rowY,
      ]),
    );
    assert.equal(stamp.ok, true, stamp.error && String(stamp.error.message));

    // (2) UPDATE x SET superseded_by = y.id — step (b), the reciprocal link
    //     the R1 branch's own condition requires.
    const stepB = await attempt(() =>
      db.query('UPDATE public.observations SET superseded_by = $1 WHERE id = $2', [rowY, rowX]),
    );
    assert.equal(stepB.ok, true, stepB.error && String(stepB.error.message));

    // (3) THE REPRODUCTION: one UPDATE that both clears Y's superseded_by
    //     (which alone would be the legal step 3(c)) AND clears Y's
    //     deleted_at, in the SAME statement.
    const combined = await attempt(() =>
      db.query(
        'UPDATE public.observations SET superseded_by = NULL, deleted_at = NULL WHERE id = $1',
        [rowY],
      ),
    );
    assert.equal(
      combined.ok,
      false,
      'tombstone immutability must dominate the R1 legal-promotion branch, not be bypassed by its early return',
    );
    assert.match(String(combined.error.message), /deleted_at is monotonic/);

    const held = await db.query(
      'SELECT superseded_by, deleted_at FROM public.observations WHERE id = $1',
      [rowY],
    );
    assert.notEqual(held.rows[0].deleted_at, null, 'the tombstone must survive the refused statement');
    assert.equal(
      held.rows[0].superseded_by,
      rowX,
      'the WHOLE statement is refused — superseded_by must not have moved either, even though its own clearing was individually legal',
    );
  });
});

test('2.10-F1: a promotion-clearing update that does NOT touch deleted_at still completes', async () => {
  // The companion to the refusal above: the legitimate three-statement §8.5
  // promotion — where the final clearing UPDATE never mentions deleted_at —
  // must remain legal after the restructure.
  await withRequest(db, ADMIN_WRITER, async () => {
    const keyFive = cellKey({ metric: 'tombstone_immutability_companion' });
    const rowX = await publishHere({
      p_sync_id: id('000ff003'),
      p_dedup_key: keyFive,
      p_metric_key: 'tombstone_immutability_companion',
    });
    const rowY = await publishHere({
      p_sync_id: id('000ff004'),
      p_dedup_key: keyFive,
      p_metric_key: 'tombstone_immutability_companion',
      p_capture_seq: 2,
      p_superseded_by: rowX,
    });

    const stepB = await attempt(() =>
      db.query('UPDATE public.observations SET superseded_by = $1 WHERE id = $2', [rowY, rowX]),
    );
    assert.equal(stepB.ok, true, stepB.error && String(stepB.error.message));

    // Step (c) — clears ONLY superseded_by; deleted_at is never named.
    const stepC = await attempt(() =>
      db.query('UPDATE public.observations SET superseded_by = NULL WHERE id = $1', [rowY]),
    );
    assert.equal(
      stepC.ok,
      true,
      `a promotion step that does not touch deleted_at must still complete: ${stepC.error && String(stepC.error.message)}`,
    );

    const settled = await db.query(
      'SELECT id, superseded_by FROM public.observations WHERE dedup_key = $1 ORDER BY capture_seq',
      [keyFive],
    );
    assert.deepEqual(
      settled.rows.map((row) => [row.id, row.superseded_by]),
      [[rowX, rowY], [rowY, null]],
      'Y is left the SOLE live row and X superseded by it, exactly as the canonical promotion requires',
    );
  });
});

// ===========================================================================
// H3. 2.10-F1 — the M2 function-body scan is case-insensitive
// ===========================================================================

// An expression-index function whose body spells the locator in upper case.
// Composite field access is an unquoted identifier reference, so
// `($1).SOURCE_ROW_REF` is functionally identical to `($1).source_row_ref`
// once Postgres parses it — the whole point of the auditor's reproduction.
const M2_WRAPPER_SQL_UPPER = `
CREATE FUNCTION public.m2_probe_upper(public.observations)
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=''
AS 'SELECT ($1).SOURCE_ROW_REF IS NULL';
`;

test('2.10-F1: an upper-case-spelled locator in an expression-index function ABORTS reapplication', async () => {
  const fresh = await bootStream();
  await fresh.exec(M2_WRAPPER_SQL_UPPER);
  await fresh.exec(
    `CREATE INDEX observations_hidden_m2_upper_idx
       ON public.observations ((public.m2_probe_upper(observations.*)))`,
  );
  await assert.rejects(
    () => fresh.exec(SQL_0004),
    /is referenced by a constraint or index on public\.observations and its body names source_row_ref \(case-insensitive\)/,
    'an upper-case spelling of the locator identifier must not evade the scan — unquoted PostgreSQL identifiers are case-insensitive even though pg_proc.prosrc is stored as literal, non-folded source text',
  );
  await fresh.close();
});

// A genuinely unrelated function reached through the same index shape,
// naming a different column in any case. The scan must not fire on it.
const M2_UNRELATED_SQL = `
CREATE FUNCTION public.m2_probe_unrelated(public.observations)
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=''
AS 'SELECT ($1).COLLECTOR_ID IS NOT NULL';
`;

test('2.10-F1: an unrelated function (no locator reference, any case) does NOT trip the scan', async () => {
  const fresh = await bootStream();
  await fresh.exec(M2_UNRELATED_SQL);
  await fresh.exec(
    `CREATE INDEX observations_unrelated_probe_idx
       ON public.observations ((public.m2_probe_unrelated(observations.*)))`,
  );
  // Reapplication must succeed: the case-insensitive scan looks for the
  // `source_row_ref` identifier specifically, not for case-variation in
  // general, so a function naming an unrelated column (even in upper case)
  // must not be mistaken for an M2 evasion.
  await fresh.exec(SQL_0004);
  await fresh.close();
});

// ===========================================================================
// I. F4 — the live-cell assertion compares the index, not its shape class
// ===========================================================================

test('F4: a wrong-columns live-cell index ABORTS the migration on reapplication', async () => {
  const fresh = await bootStream();
  await fresh.exec(`
    DROP INDEX public.observations_live_cell;
    CREATE UNIQUE INDEX observations_live_cell
      ON public.observations (org_id, sync_id) WHERE superseded_by IS NULL;
  `);
  await assert.rejects(
    () => fresh.exec(SQL_0004),
    /observations_live_cell must be UNIQUE on exactly \(org_id, dedup_key\)/,
    'a unique partial index under the right name is not the right index',
  );
  await fresh.close();
});

test('F4: a widened live-cell predicate ABORTS the migration on reapplication', async () => {
  const fresh = await bootStream();
  await fresh.exec(`
    DROP INDEX public.observations_live_cell;
    CREATE UNIQUE INDEX observations_live_cell
      ON public.observations (org_id, dedup_key) WHERE superseded_by IS NULL AND deleted_at IS NULL;
  `);
  await assert.rejects(
    () => fresh.exec(SQL_0004),
    /must be partial on exactly \(superseded_by IS NULL\)/,
    'adding deleted_at changes a ratified index shape',
  );
  await fresh.close();
});

test('F4: a FULL unique key over the cell ABORTS the migration on reapplication', async () => {
  const fresh = await bootStream();
  await fresh.exec(`
    DROP INDEX public.observations_live_cell;
    CREATE UNIQUE INDEX observations_live_cell ON public.observations (org_id, dedup_key);
  `);
  await assert.rejects(
    () => fresh.exec(SQL_0004),
    /must be partial on exactly \(superseded_by IS NULL\)/,
    'a FULL unique key makes supersession physically unrecordable',
  );
  await fresh.close();
});

// ===========================================================================
// J. F7 — reapplication posture
// ===========================================================================

test('F7: a hand-granted DELETE does not survive the next application', async () => {
  const fresh = await bootStream();
  await fresh.exec('GRANT DELETE ON public.observations TO authenticated');
  const before = await fresh.query(
    `SELECT has_table_privilege('authenticated', 'public.observations', 'DELETE') AS held`,
  );
  assert.equal(before.rows[0].held, true, 'the repro must actually create the privilege it removes');

  await fresh.exec(SQL_0004);

  const after = await fresh.query(`
    SELECT has_table_privilege('authenticated', 'public.observations', 'DELETE') AS authenticated_delete,
           has_table_privilege('anon', 'public.observations', 'DELETE') AS anon_delete,
           has_table_privilege('authenticated', 'public.observations', 'INSERT') AS authenticated_insert,
           has_table_privilege('anon', 'public.observations', 'SELECT') AS anon_select
  `);
  assert.deepEqual(after.rows[0], {
    authenticated_delete: false,
    anon_delete: false,
    authenticated_insert: false,
    anon_select: false,
  });
  await fresh.close();
});

test('F7: a hand-granted INSERT is revoked and, until then, the assertion refuses to pass', async () => {
  const fresh = await bootStream();
  await fresh.exec('GRANT INSERT ON public.observations TO anon');
  await fresh.exec(SQL_0004);
  const after = await fresh.query(
    `SELECT has_table_privilege('anon', 'public.observations', 'INSERT') AS held`,
  );
  assert.equal(after.rows[0].held, false, 'the gateway stays the only door across applications');
  await fresh.close();
});

// The gateway's exact signature — the one the REVOKE/GRANT statements name and
// the one `regprocedure` resolves. A different signature is a different
// function, which is the whole point of asserting on it.
const GATEWAY_SIG =
  'public.publish_observation(uuid, uuid, text, integer, text, text, text, text, text, timestamptz, timestamptz, text, text, text, text, bigint, bigint, text, text, text, text, double precision, text, uuid, text)';

// A GRANT the grantor is not entitled to make raises a WARNING, not an ERROR
// ("no privileges were granted"), so delegation must be measured by EFFECT.
// This runs the statement as `authenticated` and COMMITS, then the caller reads
// the resulting ACL.
async function delegateAsAuthenticated(pg, sql) {
  await pg.query('BEGIN');
  try {
    await pg.query('SET LOCAL ROLE authenticated');
    await pg.query(sql);
    await pg.query('COMMIT');
  } catch (error) {
    await pg.query('ROLLBACK');
    return String(error.message);
  }
  return null;
}

const gatewayPrivileges = (pg) =>
  pg
    .query(
      `SELECT has_function_privilege('authenticated', $1, 'EXECUTE') AS authenticated_execute,
              has_function_privilege('authenticated', $1, 'EXECUTE WITH GRANT OPTION') AS authenticated_grant_option,
              has_function_privilege('anon', $1, 'EXECUTE') AS anon_execute,
              (SELECT count(*)::int FROM pg_catalog.pg_proc p, aclexplode(p.proacl) a
                WHERE p.oid = $1::regprocedure AND a.grantee = 0) AS public_grants`,
      [GATEWAY_SIG],
    )
    .then((result) => result.rows[0]);

test('R4: the auditor\'s grant-option → reapply → delegate sequence ends with delegation impossible', async () => {
  const fresh = await bootStream();

  // Step 1 — the stray privilege a hand-fix could leave behind.
  await fresh.exec(`GRANT EXECUTE ON FUNCTION ${GATEWAY_SIG} TO authenticated WITH GRANT OPTION`);
  const granted = await gatewayPrivileges(fresh);
  assert.equal(granted.authenticated_grant_option, true, 'the repro must create the grant option it removes');

  // Step 2 — NON-VACUITY: while the grant option is held, delegation really
  // does work. Without this the final assertion could pass for the wrong reason.
  await delegateAsAuthenticated(fresh, `GRANT EXECUTE ON FUNCTION ${GATEWAY_SIG} TO anon`);
  const delegated = await gatewayPrivileges(fresh);
  assert.equal(delegated.anon_execute, true, 'the grant option is a real, exercisable capability');

  // Step 3 — reapply the exact bytes.
  await fresh.exec(SQL_0004);
  const reapplied = await gatewayPrivileges(fresh);
  assert.deepEqual(reapplied, {
    authenticated_execute: true,
    authenticated_grant_option: false,
    anon_execute: false,
    public_grants: 0,
  });

  // Step 4 — the same delegation now has no effect.
  await delegateAsAuthenticated(fresh, `GRANT EXECUTE ON FUNCTION ${GATEWAY_SIG} TO anon`);
  const ended = await gatewayPrivileges(fresh);
  assert.deepEqual(ended, {
    authenticated_execute: true,
    authenticated_grant_option: false,
    anon_execute: false,
    public_grants: 0,
  }, 'delegation is impossible and anon ends the sequence without EXECUTE');

  await fresh.close();
});

test('R4: a hand-granted anon EXECUTE on the gateway is revoked on reapplication', async () => {
  const fresh = await bootStream();
  await fresh.exec(`GRANT EXECUTE ON FUNCTION ${GATEWAY_SIG} TO anon`);
  await fresh.exec(`GRANT EXECUTE ON FUNCTION ${GATEWAY_SIG} TO PUBLIC`);
  await fresh.exec(SQL_0004);
  const after = await fresh.query(
    `SELECT has_function_privilege('anon', $1, 'EXECUTE') AS anon_execute,
            (SELECT count(*)::int FROM pg_catalog.pg_proc p, aclexplode(p.proacl) a
              WHERE p.oid = $1::regprocedure AND a.grantee = 0) AS public_grants`,
    [GATEWAY_SIG],
  );
  assert.deepEqual(after.rows[0], { anon_execute: false, public_grants: 0 });
  await fresh.close();
});

// ===========================================================================
// K. Static properties of the migration file itself
// ===========================================================================

test('STATIC: 0004 rewrites no applied file and touches no legacy mesh stream', () => {
  const executable = executableSql(SQL_0004);
  assert.equal(/legacy[-_]mesh/i.test(executable), false);
  assert.equal(/DROP\s+TABLE/i.test(executable), false);
  assert.equal(/ALTER\s+TABLE\s+public\.(orgs|devices|org_members|artists|licenses)/i.test(executable), false,
    '0001-0003 objects are not modified by this file');
});

test('STATIC: the only role literal is inside the declared-evidence admin branch', () => {
  const executable = executableSql(SQL_0004);
  const roleLiterals = executable.match(/'(owner|admin|manager|artist|viewer)'/g) || [];
  assert.deepEqual(roleLiterals, [], 'the role class is expressed through 0003\'s is_org_admin helper, never re-typed here');
  assert.match(executable, /sync_authz\.is_admin_writer/);
  assert.match(executable, /sync_authz\.is_evidence_writer/);
});

test('STATIC: every write policy carries the writer predicate and the origin binding', async () => {
  const policies = await db.query(`
    SELECT policyname, cmd, qual, with_check FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'observations'
    ORDER BY policyname
  `);
  const byName = Object.fromEntries(policies.rows.map((row) => [row.policyname, row]));
  assert.deepEqual(Object.keys(byName).sort(), [
    'observations_delete_evidence_writer',
    'observations_insert_evidence_writer',
    'observations_select_entitled',
    'observations_update_evidence_writer',
  ]);

  for (const name of [
    'observations_insert_evidence_writer',
    'observations_update_evidence_writer',
    'observations_delete_evidence_writer',
  ]) {
    const clause = `${byName[name].qual || ''} ${byName[name].with_check || ''}`;
    assert.match(clause, /is_evidence_writer/, `${name} must carry the §D predicate`);
    assert.match(clause, /is_admin_writer/, `${name} must carry the declared-evidence gate`);
  }

  for (const name of ['observations_insert_evidence_writer', 'observations_update_evidence_writer']) {
    assert.match(
      byName[name].with_check,
      /origin_install_id = sync_authz\.session_install_id\(\)/,
      `${name} must bind provenance to the session device, never to the submitted column`,
    );
  }

  assert.equal(/is_evidence_writer/.test(byName.observations_select_entitled.qual), false,
    'SELECT stays ordinary membership, per 0003\'s forward-carry register');
});
