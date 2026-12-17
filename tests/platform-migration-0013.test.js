'use strict';

// ---------------------------------------------------------------------------
// Migration 0013 -- service editions (docs/PLAN-TEAM-SYNC.md sections 1.6,
// 1.7, 4.2, unit U3). Executed, not read: 0001->0012 then 0013 (applied TWICE,
// proving idempotence) on an in-memory PGlite, with the RPCs and the storage
// policies CALLED as the authenticated role carrying a request.jwt.claims sub,
// like the 0011 and 0012 tests.
//
// Elapsed time is simulated by backdating the lease row as the superuser.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto');
const H = require('./helpers/pglite-replay.js');

const OWNER = '00000000-0000-4000-8000-00000000a11c'; // staging allowlist seed
const VIEWER = '22222222-2222-4222-8222-222222222222';
const MANAGER = '33333333-3333-4333-8333-333333333333';
const ARTISTU = '44444444-4444-4444-8444-444444444444';
const OUTSIDER = '55555555-5555-4555-8555-555555555555';
const INSTALL_OWNER = '27f58af6-a944-4e15-9894-2ab29c68ee43';
const INSTALL_V = 'bbbb0001-2ad3-45f9-b50b-a15ebb100001';
const INSTALL_M = 'cccc0001-2ad3-45f9-b50b-a15ecc100001';
const INSTALL_AR = 'dddd0001-2ad3-45f9-b50b-a15edd100001';
const ART_MAX = '66666666-6666-4666-8666-666666666661';
const ART_DELIA = '66666666-6666-4666-8666-666666666662';
const PK = 'pk-' + 'k'.repeat(40);
const SIG = 'A'.repeat(86) + '==';
const sha = (n) => n.toString(16).padStart(64, '0');

const MIG_DIR = path.join(H.REPO_ROOT, 'supabase', 'platform-migrations');
const STREAM_0012 = [
  '0001_team_platform_foundation.sql', '0002_tenant_integrity_invitations.sql',
  '0003_grants_policies_role_enforcement.sql', '0004_sync_envelope_observations.sql',
  '0005_ingest_receipts_push.sql', '0006_inapp_identity.sql',
  '0007_sync_identity_status_and_closure.sql', '0008_team_invitation_lifecycle.sql',
  '0009_member_revoke_row_count_fix.sql', '0010_editions.sql', '0011_editions_fixes.sql',
  '0012_capture_leases.sql',
];
const STREAM_0013 = [...STREAM_0012, '0013_service_editions.sql', '0013_service_editions.sql'];

const STORAGE_STUB = `
CREATE SCHEMA IF NOT EXISTS storage;
CREATE TABLE IF NOT EXISTS storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE IF NOT EXISTS storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, UNIQUE(bucket_id,name));
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO anon, authenticated;
GRANT ALL ON storage.objects TO anon, authenticated;
`;

const USERS = [
  [OWNER, 'owner@example.invalid'], [VIEWER, 'v@example.invalid'], [MANAGER, 'm@example.invalid'],
  [ARTISTU, 'ar@example.invalid'], [OUTSIDER, 'out@example.invalid'],
];

async function boot(stream) {
  const db = await PGlite.create({ extensions: { pgcrypto } });
  await db.exec('CREATE SCHEMA IF NOT EXISTS auth; CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz);');
  await db.exec(H.SUPABASE_ROLE_STUB);
  await db.exec('CREATE SCHEMA IF NOT EXISTS extensions; CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA extensions;');
  for (const [id, e] of USERS) {
    await db.query('INSERT INTO auth.users (id,email,email_confirmed_at) VALUES ($1,$2,now())', [id, e]);
  }
  await db.exec(STORAGE_STUB);
  for (const f of stream) {
    await db.exec(H.readPlatformMigration(f));
    if (f === '0002_tenant_integrity_invitations.sql') await db.exec(H.SUPABASE_DEFAULT_GRANTS);
    if (f === '0006_inapp_identity.sql') {
      await db.exec(fs.readFileSync(path.join(H.REPO_ROOT, 'supabase/provisioning/staging-owner-allowlist-seed.sql'), 'utf8'));
    }
  }
  return db;
}

async function as(db, userId, sql, params = []) {
  await db.query('SELECT set_config($1,$2,false)', ['request.jwt.claims', JSON.stringify({ sub: userId })]);
  await db.exec('SET ROLE authenticated');
  try {
    const r = await db.query(sql, params);
    return { ok: true, rows: r.rows };
  } catch (e) {
    return { ok: false, error: String(e.message) };
  } finally {
    await db.exec('RESET ROLE');
    await db.query('SELECT set_config($1,$2,false)', ['request.jwt.claims', '']);
    await db.query("SELECT set_config('app.install_id','',false)");
  }
}
const one = (r) => { if (!r.ok) throw new Error(r.error); return r.rows[0] && r.rows[0].r; };

// World: OWNER bootstraps (its device is the evidence writer); VIEWER viewer,
// MANAGER manager, ARTISTU artist. Every member enrols a keyed device.
async function world() {
  const db = await boot(STREAM_0013);
  const org = one(await as(db, OWNER, 'SELECT public.org_bootstrap($1,$2) AS r', ['Org', null])).org_id;
  const enroll = (user, install) => as(db, user,
    'SELECT public.device_enroll($1,$2,$3,NULL,NULL,$4) AS r', [org, install, 'Mac of ' + user.slice(0, 4), PK]);
  one(await enroll(OWNER, INSTALL_OWNER));
  const admit = async (userId, email, role, installId) => {
    const inv = one(await as(db, OWNER, 'SELECT public.invitation_issue($1,$2,$3::public.org_role,$4::interval) AS r', [org, email, role, '7 days']));
    one(await as(db, userId, 'SELECT public.invitation_accept($1) AS r', [inv.token]));
    one(await enroll(userId, installId));
  };
  // 0012 (owner ruling 2026-09-01): only owner/admin/manager capture, so the
  // capturing teammate is a manager, scoped away from Delia by a restrict row.
  await admit(VIEWER, 'v@example.invalid', 'manager', INSTALL_V);
  await admit(MANAGER, 'm@example.invalid', 'manager', INSTALL_M);
  await admit(ARTISTU, 'ar@example.invalid', 'artist', INSTALL_AR);
  await db.query('INSERT INTO public.artists (id, org_id, display_name) VALUES ($1,$2,$3),($4,$2,$5)',
    [ART_MAX, org, 'Elias', ART_DELIA, 'Delia']);
  // VIEWER (a manager) sees Elias, not Delia: a manager restrict row.
  await db.query("INSERT INTO public.artist_access (org_id, subject_user_id, artist_id, mode) VALUES ($1,$2,$3,'restrict')",
    [org, VIEWER, ART_DELIA]);

  const part = (artist, svc) => `artist:${artist}:${svc}`;
  const svcPath = (artist, svc, seq) => `${org}/${artist}/svc-${svc}-${seq}.sae`;
  const acquire = (user, install, service, artist = ART_MAX) => as(db, user,
    'SELECT public.capture_lease_acquire($1,$2,$3,$4) AS r', [org, install, service, artist]);
  const release = (user, install, leaseId) => as(db, user,
    'SELECT public.capture_lease_release($1,$2,$3) AS r', [org, install, leaseId]);
  // Service commit with sane defaults; any field overridable.
  const scommit = (user, install, lease, o = {}) => {
    const svc = o.service || 'spotify';
    const artist = o.artist || ART_MAX;
    const seq = o.seq || 1;
    const base = o.base !== undefined ? o.base : seq - 1;
    return as(db, user,
      'SELECT public.service_edition_commit($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS r',
      [org, install, o.partition || part(artist, svc), seq, base,
        o.path || svcPath(artist, svc, seq), o.sha || sha(1000 + seq), 1000, SIG, '{}',
        o.leaseId || (lease && lease.lease_id), o.fence !== undefined ? o.fence : (lease && lease.fence)]);
  };
  const bcommit = (partition, seq, digest = sha(seq), p = null) => as(db, OWNER,
    'SELECT public.edition_commit($1,$2,$3,$4,$5,$6,$7,$8,$9) AS r',
    [org, INSTALL_OWNER, partition, seq,
      p || `${org}/${partition === 'org' ? 'org' : partition.slice(7, 43)}/${seq}.sae`, digest, 1000, SIG, '{}']);
  const head = async (partition) => (await db.query(
    'SELECT * FROM public.edition_heads WHERE org_id = $1 AND partition_key = $2', [org, partition])).rows[0];
  const logRows = async (partition) => (await db.query(
    'SELECT * FROM public.edition_log WHERE org_id = $1 AND partition_key = $2 ORDER BY seq', [org, partition])).rows;
  const leaseRow = async (service) => (await db.query(
    'SELECT * FROM public.capture_leases WHERE org_id = $1 AND service = $2', [org, service])).rows[0];
  const leaseLog = async () => (await db.query(
    'SELECT * FROM public.capture_lease_log WHERE org_id = $1 ORDER BY id', [org])).rows;
  const ago = (service, acquiredAgo, beatAgo) => db.query(
    `UPDATE public.capture_leases SET acquired_at = now() - $3::interval,
       hard_expires_at = now() - $3::interval + interval '45 minutes',
       last_beat_at = now() - $4::interval
     WHERE org_id = $1 AND service = $2`, [org, service, acquiredAgo, beatAgo]);
  const deviceId = async (install) => (await db.query('SELECT id FROM public.devices WHERE install_id = $1', [install])).rows[0].id;
  const putObject = (user, name, bucket = 'editions') => as(db, user,
    'INSERT INTO storage.objects (bucket_id, name) VALUES ($1,$2) RETURNING name AS r', [bucket, name]);
  const updObject = (user, name) => as(db, user,
    'UPDATE storage.objects SET owner = owner WHERE bucket_id = $1 AND name = $2 RETURNING name AS r', ['editions', name]);
  const delObject = (user, name) => as(db, user,
    'DELETE FROM storage.objects WHERE bucket_id = $1 AND name = $2 RETURNING name AS r', ['editions', name]);
  const seeObject = (user, name) => as(db, user,
    'SELECT name AS r FROM storage.objects WHERE bucket_id = $1 AND name = $2', ['editions', name]);
  const v1 = (user) => as(db, user, 'SELECT * FROM public.edition_heads_since($1, NULL)', [org]);
  const v2 = (user) => as(db, user, 'SELECT * FROM public.edition_heads_since_v2($1, NULL)', [org]);
  return {
    db, org, part, svcPath, acquire, release, scommit, bcommit, head, logRows, leaseRow, leaseLog,
    ago, deviceId, putObject, updObject, delObject, seeObject, v1, v2,
  };
}

test('0013 is pure ASCII and refuses to apply without 0012', async () => {
  const bytes = fs.readFileSync(path.join(MIG_DIR, '0013_service_editions.sql'));
  const bad = bytes.findIndex((b) => b > 0x7e || (b < 0x20 && b !== 0x0a && b !== 0x0d && b !== 0x09));
  assert.equal(bad, -1, `non-ASCII byte at offset ${bad}`);
  const db = await boot(STREAM_0012.slice(0, 11)); // through 0011 only
  await assert.rejects(db.exec(H.readPlatformMigration('0013_service_editions.sql')), /0013 precondition failed/);
});

test('happy path: the lease holder commits seq 1 then 2; head, log and lease record the sender', async () => {
  const w = await world();
  const lease = one(await w.acquire(VIEWER, INSTALL_V, 'spotify'));
  const c1 = one(await w.scommit(VIEWER, INSTALL_V, lease, { seq: 1 }));
  assert.equal(c1.replayed, false);
  assert.equal(c1.service, 'spotify');
  assert.equal(Number(c1.seq), 1);
  const c2 = one(await w.scommit(VIEWER, INSTALL_V, lease, { seq: 2 }));
  assert.equal(Number(c2.base_seq), 1);
  const h = await w.head(w.part(ART_MAX, 'spotify'));
  assert.equal(Number(h.seq), 2);
  assert.equal(h.artist_id, ART_MAX);
  assert.equal(h.writer_device_id, await w.deviceId(INSTALL_V));
  assert.equal(h.lease_id, lease.lease_id);
  assert.equal(Number(h.fence), Number(lease.fence));
  assert.equal(h.object_path, w.svcPath(ART_MAX, 'spotify', 2));
  const log = await w.logRows(w.part(ART_MAX, 'spotify'));
  assert.deepEqual(log.map((r) => Number(r.seq)), [1, 2]);
  assert.equal(log[1].committed_by, VIEWER);
  assert.deepEqual((await w.leaseRow('spotify')).committed_seqs.map(Number), [1, 2]);
  one(await w.release(VIEWER, INSTALL_V, lease.lease_id));
  assert.deepEqual((await w.leaseLog())[0].committed_seqs.map(Number), [1, 2]);
});

test('pitches (owner 2026-10-19): the one pitches lease commits artist:<uuid>:pitches; its object path, upload and lock are its own', async () => {
  const w = await world();
  const sp = one(await w.acquire(VIEWER, INSTALL_V, 'spotify'));
  // A different lock: the Spotify holder does not block pitches, and vice versa.
  const pl = one(await w.acquire(MANAGER, INSTALL_M, 'pitches'));
  assert.equal((await w.putObject(MANAGER, w.svcPath(ART_MAX, 'pitches', 1))).ok, true);
  const c1 = one(await w.scommit(MANAGER, INSTALL_M, pl, { service: 'pitches', seq: 1 }));
  assert.equal(c1.service, 'pitches');
  const h = await w.head(w.part(ART_MAX, 'pitches'));
  assert.equal(Number(h.seq), 1);
  assert.equal(h.object_path, w.svcPath(ART_MAX, 'pitches', 1));
  // The pitches lease never commits a streaming partition, nor Spotify's pitches.
  assert.match((await w.scommit(MANAGER, INSTALL_M, pl, { service: 'spotify', seq: 1 })).error, /E_LEASE/);
  assert.match((await w.scommit(VIEWER, INSTALL_V, sp, { service: 'pitches', seq: 2 })).error, /E_LEASE/);
  // A second pitches acquire is refused while it is held.
  assert.match((await w.acquire(VIEWER, INSTALL_V, 'pitches')).error, /E_LEASE_HELD/);
});

test('pin 5: lease id, fence, holder device, artist and service must all match the live lease', async () => {
  const w = await world();
  const lease = one(await w.acquire(VIEWER, INSTALL_V, 'spotify'));
  const other = '99999999-9999-4999-8999-999999999999';
  assert.match((await w.scommit(VIEWER, INSTALL_V, lease, { leaseId: other })).error, /E_LEASE_LOST/);
  assert.match((await w.scommit(VIEWER, INSTALL_V, lease, { fence: Number(lease.fence) + 1 })).error, /E_LEASE_LOST/);
  assert.match((await w.scommit(MANAGER, INSTALL_M, lease)).error, /E_LEASE_NOT_HOLDER/);
  await w.db.query('DELETE FROM public.artist_access WHERE org_id = $1 AND subject_user_id = $2 AND artist_id = $3',
    [w.org, VIEWER, ART_DELIA]);
  // Review N1: no artist binding -- the Spotify lease commits Delia's
  // partition too once the holder can see Delia (judged per partition).
  assert.equal(Number(one(await w.scommit(VIEWER, INSTALL_V, lease, { artist: ART_DELIA })).seq), 1);
  assert.equal(Number((await w.head(w.part(ART_DELIA, 'spotify'))).seq), 1);
  assert.match((await w.scommit(VIEWER, INSTALL_V, lease, { service: 'apple' })).error, /E_LEASE_LOST/);
  // The owner (writer device, admin) without the lease is refused too.
  assert.match((await w.scommit(OWNER, INSTALL_OWNER, lease)).error, /E_LEASE_NOT_HOLDER/);
  assert.equal(await w.head(w.part(ART_MAX, 'spotify')), undefined);
  assert.equal((await w.logRows(w.part(ART_MAX, 'spotify'))).length, 0);
  // A lease that ran out (no heartbeat for 5 min) commits nothing.
  await w.ago('spotify', '10 minutes', '5 minutes 1 second');
  assert.match((await w.scommit(VIEWER, INSTALL_V, lease)).error, /E_LEASE_LOST/);
  // Commit grace: past the 40 min heartbeat cap but before 45 min still commits.
  const w2 = await world();
  const l2 = one(await w2.acquire(VIEWER, INSTALL_V, 'apple'));
  await w2.ago('apple', '44 minutes', '4 minutes');
  assert.ok((await w2.scommit(VIEWER, INSTALL_V, l2, { service: 'apple' })).ok);
  await w2.ago('apple', '45 minutes 1 second', '4 minutes');
  assert.match((await w2.scommit(VIEWER, INSTALL_V, l2, { service: 'apple', seq: 2 })).error, /E_LEASE_LOST/);
});

test('pin 5: compare-and-swap -- base_seq must equal the current head seq', async () => {
  const w = await world();
  const lease = one(await w.acquire(VIEWER, INSTALL_V, 'spotify'));
  // No head yet: base must be 0.
  assert.match((await w.scommit(VIEWER, INSTALL_V, lease, { seq: 2, base: 1 })).error, /E_SERVICE_BASE_STALE/);
  one(await w.scommit(VIEWER, INSTALL_V, lease, { seq: 1 }));
  // Same seq, different bytes: the base (0) is behind the head (1).
  assert.match((await w.scommit(VIEWER, INSTALL_V, lease, { seq: 1, sha: sha(77) })).error, /E_SERVICE_BASE_STALE/);
  // Skipping ahead.
  assert.match((await w.scommit(VIEWER, INSTALL_V, lease, { seq: 3, base: 2 })).error, /E_SERVICE_BASE_STALE/);
  // seq must be base + 1.
  assert.match((await w.scommit(VIEWER, INSTALL_V, lease, { seq: 3, base: 1 })).error, /E_EDITION_BAD_ARGUMENT/);
  assert.match((await w.scommit(VIEWER, INSTALL_V, lease, { seq: 1, base: -1 })).error, /E_EDITION_BAD_ARGUMENT/);
  assert.equal(Number((await w.head(w.part(ART_MAX, 'spotify'))).seq), 1);
  assert.equal((await w.logRows(w.part(ART_MAX, 'spotify'))).length, 1);
});

test('replay: an exact retry of the current head replays; any older or foreign replay is refused', async () => {
  const w = await world();
  const lease = one(await w.acquire(VIEWER, INSTALL_V, 'spotify'));
  one(await w.scommit(VIEWER, INSTALL_V, lease, { seq: 1 }));
  one(await w.scommit(VIEWER, INSTALL_V, lease, { seq: 2 }));
  const again = one(await w.scommit(VIEWER, INSTALL_V, lease, { seq: 2 }));
  assert.equal(again.replayed, true);
  // Old commit (seq 1) replayed under the live lease: stale.
  assert.match((await w.scommit(VIEWER, INSTALL_V, lease, { seq: 1 })).error, /E_SERVICE_BASE_STALE/);
  // Old bytes at a new seq: reused object.
  assert.match((await w.scommit(VIEWER, INSTALL_V, lease, { seq: 3, sha: sha(1001) })).error, /E_EDITION_OBJECT_REUSED/);
  one(await w.release(VIEWER, INSTALL_V, lease.lease_id));
  // After release the exact retry still replays (moves nothing) ...
  assert.equal(one(await w.scommit(VIEWER, INSTALL_V, lease, { seq: 2 })).replayed, true);
  // ... but an old commit, or a new one, under the ended lease is lost.
  assert.match((await w.scommit(VIEWER, INSTALL_V, lease, { seq: 1 })).error, /E_LEASE_LOST/);
  assert.match((await w.scommit(VIEWER, INSTALL_V, lease, { seq: 3 })).error, /E_LEASE_LOST/);
  // A different lease cannot replay the head as its own.
  const l2 = one(await w.acquire(MANAGER, INSTALL_M, 'spotify'));
  assert.match((await w.scommit(MANAGER, INSTALL_M, l2, { seq: 2 })).error, /E_SERVICE_BASE_STALE/);
  assert.equal((await w.logRows(w.part(ART_MAX, 'spotify'))).length, 2);
  // The new holder continues the single chain at 3.
  assert.ok((await w.scommit(MANAGER, INSTALL_M, l2, { seq: 3 })).ok);
});

test('pin 4 (server): stale resume -- the sleeper\'s commit is refused after a newer lease committed', async () => {
  const w = await world();
  const a = one(await w.acquire(VIEWER, INSTALL_V, 'spotify'));
  await w.ago('spotify', '7 minutes', '7 minutes');
  const b = one(await w.acquire(MANAGER, INSTALL_M, 'spotify'));
  one(await w.scommit(MANAGER, INSTALL_M, b, { seq: 1, sha: sha(501) }));
  const late = await w.scommit(VIEWER, INSTALL_V, a, { seq: 1, sha: sha(502) });
  assert.match(late.error, /E_LEASE_LOST/);
  const log = await w.logRows(w.part(ART_MAX, 'spotify'));
  assert.equal(log.length, 1);
  assert.equal(log[0].sha256, sha(501));
  assert.equal(log[0].committed_by, MANAGER);
});

test('revoked device, demoted member and artist role are refused; heads they committed stay valid (review F2)', async () => {
  const w = await world();
  const lease = one(await w.acquire(VIEWER, INSTALL_V, 'spotify'));
  one(await w.scommit(VIEWER, INSTALL_V, lease, { seq: 1 }));
  let row = (one({ ok: true, rows: [{ r: (await w.v2(MANAGER)).rows.find((x) => x.kind === 'service') }] }));
  assert.equal(row.writer_active, true);
  // Revoke the device: commit refused; the lease is closed revoked by 0012.
  await w.db.query('UPDATE public.devices SET revoked_at = now() WHERE install_id = $1', [INSTALL_V]);
  assert.match((await w.scommit(VIEWER, INSTALL_V, lease, { seq: 2 })).error, /E_SERVICE_NOT_PERMITTED/);
  // F2: authority was judged at commit time; the head stays valid.
  row = (await w.v2(MANAGER)).rows.find((x) => x.kind === 'service');
  assert.equal(row.writer_active, true);
  assert.equal(row.sender_public_key, PK);
  assert.equal(Number((await w.head(w.part(ART_MAX, 'spotify'))).seq), 1);

  // Demotion to the artist role.
  const w2 = await world();
  const l2 = one(await w2.acquire(MANAGER, INSTALL_M, 'apple'));
  one(await w2.scommit(MANAGER, INSTALL_M, l2, { service: 'apple', seq: 1 }));
  await w2.db.query("UPDATE public.org_members SET role = 'artist' WHERE user_id = $1", [MANAGER]);
  assert.match((await w2.scommit(MANAGER, INSTALL_M, l2, { service: 'apple', seq: 2 })).error, /E_SERVICE_NOT_PERMITTED/);
  assert.equal((await w2.v2(OWNER)).rows.find((x) => x.kind === 'service').writer_active, true, 'F2: committed while authorised');
  // The artist role never commits, outsiders are not entitled.
  assert.match((await w2.scommit(ARTISTU, INSTALL_AR, l2, { service: 'apple', seq: 2 })).error, /E_SERVICE_NOT_PERMITTED/);
  assert.match((await w2.scommit(OUTSIDER, INSTALL_AR, l2, { service: 'apple', seq: 2 })).error, /E_EDITION_NOT_ENTITLED/);

  // A sender may send only for an artist it can see (it must read the head).
  // 0012 refuses the lock itself; a restrict row added mid-lease is caught at commit.
  const w3 = await world();
  assert.match((await w3.acquire(VIEWER, INSTALL_V, 'pandora', ART_DELIA)).error, /E_LEASE_ARTIST_FORBIDDEN/);
  await w3.db.query('DELETE FROM public.artist_access WHERE org_id = $1 AND subject_user_id = $2 AND artist_id = $3',
    [w3.org, VIEWER, ART_DELIA]);
  const lk = one(await w3.acquire(VIEWER, INSTALL_V, 'pandora', ART_DELIA));
  await w3.db.query("INSERT INTO public.artist_access (org_id, subject_user_id, artist_id, mode) VALUES ($1,$2,$3,'restrict')",
    [w3.org, VIEWER, ART_DELIA]);
  assert.match((await w3.scommit(VIEWER, INSTALL_V, lk, { service: 'pandora', artist: ART_DELIA })).error, /E_SERVICE_NOT_PERMITTED/);
  assert.equal((await w3.putObject(VIEWER, w3.svcPath(ART_DELIA, 'pandora', 1))).ok, false);
});

test('owner base/whole-artist commits work exactly as before; suffixed partitions are refused there', async () => {
  const w = await world();
  const max = `artist:${ART_MAX}`;
  assert.equal(one(await w.bcommit('org', 1)).replayed, false);
  assert.equal(one(await w.bcommit(max, 1, sha(11))).replayed, false);
  assert.equal(one(await w.bcommit(max, 2, sha(12))).replayed, false);
  assert.equal(one(await w.bcommit(max, 2, sha(12))).replayed, true);
  assert.match((await w.bcommit(max, 1, sha(11))).error, /E_EDITION_SEQ_STALE/);
  assert.match((await w.bcommit(max, 2, sha(13))).error, /E_EDITION_SEQ_CONFLICT/);
  assert.match((await w.bcommit(max, 3, sha(11))).error, /E_EDITION_OBJECT_REUSED/);
  assert.match((await w.bcommit(max, 3, sha(14), `${w.org}/${ART_MAX}/svc-spotify-3.sae`)).error, /E_EDITION_PATH_INVALID/);
  const h = await w.head(max);
  assert.equal(h.lease_id, null);
  assert.equal(h.fence, null);
  // Service partitions never move through edition_commit, even for the owner.
  for (const p of [w.part(ART_MAX, 'spotify'), `artist:${ART_MAX}:youtube`]) {
    const r = await as(w.db, OWNER, 'SELECT public.edition_commit($1,$2,$3,$4,$5,$6,$7,$8,$9) AS r',
      [w.org, INSTALL_OWNER, p, 1, `${w.org}/${ART_MAX}/1.sae`, sha(900), 1000, SIG, '{}']);
    assert.match(r.error, /E_EDITION_PARTITION_INVALID/);
  }
  // A viewer still cannot move a base head.
  const vr = await as(w.db, VIEWER, 'SELECT public.edition_commit($1,$2,$3,$4,$5,$6,$7,$8,$9) AS r',
    [w.org, INSTALL_V, max, 3, `${w.org}/${ART_MAX}/3.sae`, sha(15), 1000, SIG, '{}']);
  assert.match(vr.error, /E_EDITION_NOT_WRITER/);
  // service_edition_commit never moves a base or org partition.
  const lease = one(await w.acquire(OWNER, INSTALL_OWNER, 'spotify'));
  for (const p of [max, 'org', `artist:${ART_MAX}:youtube`]) {
    assert.match((await w.scommit(OWNER, INSTALL_OWNER, lease, { partition: p })).error, /E_EDITION_PARTITION_INVALID/);
  }
  // The owner may capture streaming too -- under a lease.
  assert.ok((await w.scommit(OWNER, INSTALL_OWNER, lease, { seq: 1 })).ok);
  assert.equal(Number((await w.head(max)).seq), 2);
});

test('path pin: service objects are svc-<service>-<seq>.sae and never collide with base paths', async () => {
  const w = await world();
  const lease = one(await w.acquire(VIEWER, INSTALL_V, 'spotify'));
  for (const p of [
    `${w.org}/${ART_MAX}/1.sae`,                       // base-style path
    `${w.org}/${ART_MAX}/svc-apple-1.sae`,             // other service
    `${w.org}/${ART_MAX}/svc-spotify-2.sae`,           // other seq
    `${w.org}/${ART_DELIA}/svc-spotify-1.sae`,        // other artist dir
    `${w.org}/org/svc-spotify-1.sae`,
  ]) {
    assert.match((await w.scommit(VIEWER, INSTALL_V, lease, { path: p })).error, /E_EDITION_PATH_INVALID/, p);
  }
  // The owner's base seq 1 and the service seq 1 for the same artist coexist.
  one(await w.bcommit(`artist:${ART_MAX}`, 1, sha(1)));
  one(await w.scommit(VIEWER, INSTALL_V, lease, { seq: 1 }));
  assert.notEqual((await w.head(`artist:${ART_MAX}`)).object_path, (await w.head(w.part(ART_MAX, 'spotify'))).object_path);
});

test('storage: the lease holder uploads only its next svc object; base, covers and deletes stay writer-only', async () => {
  const w = await world();
  const lease = one(await w.acquire(VIEWER, INSTALL_V, 'spotify'));
  const s1 = w.svcPath(ART_MAX, 'spotify', 1);
  // Wrong shapes for the holder.
  for (const name of [
    `${w.org}/${ART_MAX}/1.sae`,
    w.svcPath(ART_MAX, 'spotify', 2),
    w.svcPath(ART_MAX, 'apple', 1),
    w.svcPath(ART_DELIA, 'spotify', 1),
    `${w.org}/org/svc-spotify-1.sae`,
    `${w.org}/${ART_MAX}/svc-spotify-01.sae`,
  ]) {
    assert.equal((await w.putObject(VIEWER, name)).ok, false, name);
  }
  // Other members without the lease, including the owner's writer.
  assert.equal((await w.putObject(MANAGER, s1)).ok, false);
  assert.equal((await w.putObject(OWNER, s1)).ok, false);
  assert.equal((await w.putObject(ARTISTU, s1)).ok, false);
  // The holder's next object: insert, then upsert-style update before commit.
  { const r = await w.putObject(VIEWER, s1); assert.ok(r.ok, r.error); }
  assert.equal((await w.updObject(VIEWER, s1)).rows.length, 1);
  one(await w.scommit(VIEWER, INSTALL_V, lease, { seq: 1 }));
  // Committed: immutable.
  assert.equal((await w.updObject(VIEWER, s1)).rows.length, 0);
  // Teammates never delete; readers can read.
  assert.equal((await w.delObject(VIEWER, s1)).rows.length, 0);
  assert.equal((await w.seeObject(MANAGER, s1)).rows.length, 1);
  // Next seq allowed now; a dead lease writes nothing.
  assert.ok((await w.putObject(VIEWER, w.svcPath(ART_MAX, 'spotify', 2))).ok);
  await w.ago('spotify', '10 minutes', '6 minutes');
  assert.equal((await w.putObject(VIEWER, w.svcPath(ART_MAX, 'spotify', 3))).ok, false);
  // Base and covers rules are unchanged: the writer's owner only.
  assert.ok((await w.putObject(OWNER, `${w.org}/${ART_MAX}/1.sae`)).ok);
  assert.equal((await w.putObject(VIEWER, `${w.org}/${ART_MAX}/2.sae`)).ok, false);
  const cover = `${w.org}/${ART_MAX}/${'c'.repeat(40)}-${'d'.repeat(16)}.jpg`;
  assert.equal((await w.putObject(VIEWER, cover, 'covers')).ok, false);
  assert.ok((await w.putObject(OWNER, cover, 'covers')).ok);
  // The writer may delete an uncommitted svc object but never the current head.
  assert.equal((await w.delObject(OWNER, w.svcPath(ART_MAX, 'spotify', 2))).rows.length, 1);
  assert.equal((await w.delObject(OWNER, s1)).rows.length, 0);
});

test('feeds: v1 never shows service heads; v2 lists the latest per partition to readers under RLS', async () => {
  const w = await world();
  one(await w.bcommit('org', 1));
  one(await w.bcommit(`artist:${ART_MAX}`, 1, sha(11)));
  const lease = one(await w.acquire(VIEWER, INSTALL_V, 'spotify'));
  one(await w.scommit(VIEWER, INSTALL_V, lease, { seq: 1 }));
  one(await w.scommit(VIEWER, INSTALL_V, lease, { seq: 2 }));
  const al = one(await w.acquire(MANAGER, INSTALL_M, 'apple', ART_DELIA));
  one(await w.scommit(MANAGER, INSTALL_M, al, { service: 'apple', artist: ART_DELIA, seq: 1, sha: sha(4242) }));

  const v1 = await w.v1(MANAGER);
  assert.ok(v1.ok, v1.error);
  assert.deepEqual(v1.rows.map((r) => r.partition_key).sort(), ['artist:' + ART_MAX, 'org'].sort());

  const v2 = await w.v2(MANAGER);
  assert.ok(v2.ok, v2.error);
  const byPart = Object.fromEntries(v2.rows.map((r) => [r.partition_key, r]));
  assert.equal(v2.rows.length, 4);
  assert.equal(byPart.org.kind, 'org');
  assert.equal(byPart['artist:' + ART_MAX].kind, 'base');
  const sp = byPart[w.part(ART_MAX, 'spotify')];
  assert.equal(sp.kind, 'service');
  assert.equal(sp.service, 'spotify');
  assert.equal(Number(sp.seq), 2, 'latest head only');
  assert.equal(sp.lease_id, lease.lease_id);
  assert.equal(Number(sp.fence), Number(lease.fence));
  assert.equal(sp.sender_public_key, PK);
  assert.equal(sp.writer_device_id, await w.deviceId(INSTALL_V));
  assert.equal(sp.writer_active, true);
  assert.equal(byPart['artist:' + ART_MAX].writer_active, true);
  assert.equal(byPart[w.part(ART_DELIA, 'apple')].service, 'apple');

  // Direct SELECT under RLS sees the same service heads; no client writes.
  const direct = await as(w.db, VIEWER, 'SELECT partition_key AS r FROM public.edition_heads ORDER BY 1');
  assert.deepEqual(direct.rows.map((r) => r.r).sort(),
    ['artist:' + ART_MAX, w.part(ART_MAX, 'spotify'), 'org'].sort(), 'viewer: granted artist only');
  assert.ok(!(await w.v2(VIEWER)).rows.some((r) => r.artist_id === ART_DELIA));
  assert.equal((await as(w.db, VIEWER, "UPDATE public.edition_heads SET seq = 9 RETURNING seq AS r")).ok, false);
  // Outsiders see nothing; the artist role sees no org scope.
  assert.match((await w.v2(OUTSIDER)).error, /E_EDITION_NOT_ENTITLED/);
  const ar = await w.v2(ARTISTU);
  assert.ok(ar.ok, ar.error);
  assert.ok(!ar.rows.some((r) => r.kind === 'org'));
  // The cursor works on v2 as on v1.
  const since = await as(w.db, MANAGER, 'SELECT count(*)::int AS r FROM public.edition_heads_since_v2($1, now() + interval \'1 minute\')', [w.org]);
  assert.equal(one(since), 0);
});

test('prune (0011) keeps the newest 3 per service partition; base partitions are untouched', async () => {
  const w = await world();
  for (let s = 1; s <= 4; s += 1) one(await w.bcommit(`artist:${ART_MAX}`, s, sha(10 + s)));
  const lease = one(await w.acquire(VIEWER, INSTALL_V, 'spotify'));
  for (let s = 1; s <= 5; s += 1) one(await w.scommit(VIEWER, INSTALL_V, lease, { seq: s }));
  assert.match((await as(w.db, VIEWER, 'SELECT * FROM public.edition_prune($1,$2)', [w.org, INSTALL_V])).error, /E_EDITION_NOT_WRITER/);
  const p = await as(w.db, OWNER, 'SELECT object_path, partition_key, seq FROM public.edition_prune($1,$2) ORDER BY object_path', [w.org, INSTALL_OWNER]);
  assert.ok(p.ok, p.error);
  assert.deepEqual(p.rows.map((r) => r.object_path.split('/').pop()),
    ['1.sae', 'svc-spotify-1.sae', 'svc-spotify-2.sae']);
  const p2 = await as(w.db, OWNER, 'SELECT object_path FROM public.edition_prune($1,$2)', [w.org, INSTALL_OWNER]);
  assert.ok(p2.ok, p2.error);
  assert.equal(p2.rows.length, 3);
});

test('grants: new RPCs are authenticated-only; internal helpers have no client grant', async () => {
  const w = await world();
  const q = async (fn) => (await w.db.query(
    "SELECT has_function_privilege('authenticated', $1, 'EXECUTE') AS a, has_function_privilege('anon', $1, 'EXECUTE') AS n", [fn])).rows[0];
  for (const fn of [
    'public.service_edition_commit(uuid,uuid,text,bigint,bigint,text,text,bigint,text,jsonb,uuid,bigint)',
    'public.edition_heads_since_v2(uuid,timestamptz)',
    'public.edition_commit(uuid,uuid,text,bigint,text,text,bigint,text,jsonb)',
    'public.edition_heads_since(uuid,timestamptz)',
  ]) {
    assert.deepEqual(await q(fn), { a: true, n: false }, fn);
  }
  for (const fn of [
    'sync_authz.service_of_partition(text)', 'sync_authz.edition_partition_is_suffixed(text)',
    'sync_authz.user_is_streaming_sender(uuid,uuid)',
    'sync_authz.caller_may_write_service_object(uuid,uuid,text,bigint)',
  ]) {
    assert.deepEqual(await q(fn), { a: false, n: false }, fn);
  }
  const svc = await w.db.query("SELECT sync_authz.service_of_partition($1) AS a, sync_authz.service_of_partition($2) AS b, sync_authz.service_of_partition('org') AS c",
    [`artist:${ART_MAX}:pandora`, `artist:${ART_MAX}`]);
  assert.deepEqual(svc.rows[0], { a: 'pandora', b: null, c: null });
});

test('review F2: a revoked sender\'s head stays readable and is the base for the next teammate', async () => {
  const w = await world();
  const P = w.part(ART_MAX, 'spotify');
  // Lilly (VIEWER, a manager) captures Elias x Spotify seq 1 and 2.
  const a = one(await w.acquire(VIEWER, INSTALL_V, 'spotify'));
  for (const seq of [1, 2]) {
    one(await w.putObject(VIEWER, w.svcPath(ART_MAX, 'spotify', seq)));
    one(await w.scommit(VIEWER, INSTALL_V, a, { seq }));
  }
  const lillyDevice = await w.deviceId(INSTALL_V);
  let h = await w.head(P);
  assert.equal(h.sender_device_id, lillyDevice);
  assert.equal(h.sender_public_key, PK);
  assert.equal(h.sender_role, 'manager');

  // Lilly leaves: device revoked AND membership demoted; then her device row is
  // even rotated to a new key -- the head keeps the key it was signed with.
  await w.db.query('UPDATE public.devices SET revoked_at = now(), public_key = $2 WHERE install_id = $1', [INSTALL_V, 'pk-rotated']);
  await w.db.query("UPDATE public.org_members SET role = 'artist' WHERE user_id = $1", [VIEWER]);

  // Owner and manager still see the head with the RECORDED key and can read its object.
  for (const reader of [OWNER, MANAGER]) {
    const r = (await w.v2(reader)).rows.find((x) => x.partition_key === P);
    assert.equal(Number(r.seq), 2);
    assert.equal(r.writer_active, true);
    assert.equal(r.sender_public_key, PK);
    assert.equal(r.writer_public_key, PK);
    assert.equal(r.writer_device_id, lillyDevice);
    assert.equal(one(await w.seeObject(reader, w.svcPath(ART_MAX, 'spotify', 2))), w.svcPath(ART_MAX, 'spotify', 2));
  }

  // Revoked Lilly can commit nothing new (lease closed by 0012, device revoked).
  assert.match((await w.scommit(VIEWER, INSTALL_V, a, { seq: 3 })).error, /E_SERVICE_NOT_PERMITTED/);
  assert.equal((await w.putObject(VIEWER, w.svcPath(ART_MAX, 'spotify', 3))).ok, false);

  // The manager acquires and publishes seq 3 over Lilly's seq 2.
  const b = one(await w.acquire(MANAGER, INSTALL_M, 'spotify'));
  assert.equal(Number(b.head_seq), 2);
  one(await w.putObject(MANAGER, w.svcPath(ART_MAX, 'spotify', 3)));
  one(await w.scommit(MANAGER, INSTALL_M, b, { seq: 3 }));
  h = await w.head(P);
  assert.equal(Number(h.seq), 3);
  assert.equal(h.sender_device_id, await w.deviceId(INSTALL_M));
  // And the owner after that.
  one(await w.release(MANAGER, INSTALL_M, b.lease_id));
  const c = one(await w.acquire(OWNER, INSTALL_OWNER, 'spotify'));
  one(await w.scommit(OWNER, INSTALL_OWNER, c, { seq: 4 }));
  assert.equal((await w.head(P)).sender_role, 'owner');

  // Heads of another org are never visible.
  const other = await w.v2(OUTSIDER);
  assert.match(other.error, /E_EDITION_NOT_ENTITLED/);
  const direct = await as(w.db, OUTSIDER, 'SELECT partition_key AS r FROM public.edition_heads');
  assert.deepEqual(direct.ok ? direct.rows : [], []);

  // The snapshot is mandatory on a service head and forbidden on base/org heads.
  const bad = await w.db.query("UPDATE public.edition_heads SET sender_public_key = NULL WHERE org_id = $1 AND partition_key = $2", [w.org, P]).then(() => 'ok', (e) => String(e.message));
  assert.match(bad, /edition_heads_lease_shape/);
});
