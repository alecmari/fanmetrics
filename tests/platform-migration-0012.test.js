'use strict';

// ---------------------------------------------------------------------------
// Migration 0012 -- capture leases (docs/PLAN-TEAM-SYNC.md sections 3, 4.1,
// unit U2). Executed, not read: 0001->0011 then 0012 (applied TWICE, proving
// idempotence) on an in-memory PGlite, with the RPCs CALLED as the
// authenticated role carrying a request.jwt.claims sub, like the 0011 test.
//
// Server clock only: no RPC takes a client time. Elapsed time is simulated by
// backdating the lease row's timestamps as the superuser (the plan's
// "timestamps backdated by UPDATE" check style).
//
// PGlite is a single connection, so the double-acquire race is pinned as two
// back-to-back acquires; the true parallel race is the plan's [R] repro.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto');
const H = require('./helpers/pglite-replay.js');

const OWNER = '00000000-0000-4000-8000-00000000a11c'; // staging allowlist seed
const ADMIN2 = '11111111-1111-4111-8111-111111111111';
const ZOE = '22222222-2222-4222-8222-222222222222'; // a second manager
const VIEWER = '88888888-8888-4888-8888-888888888888';
const INSTALL_VW = 'eeee0001-2ad3-45f9-b50b-a15eee100001';
const MANAGER = '33333333-3333-4333-8333-333333333333';
const ARTISTU = '44444444-4444-4444-8444-444444444444';
const OUTSIDER = '55555555-5555-4555-8555-555555555555';
const INSTALL_OWNER = '27f58af6-a944-4e15-9894-2ab29c68ee43';
const INSTALL_OWNER2 = '27f58af6-a944-4e15-9894-2ab29c68ee44';
const INSTALL_A2 = 'aaaa0001-2ad3-45f9-b50b-a15eaa100001';
const INSTALL_V = 'bbbb0001-2ad3-45f9-b50b-a15ebb100001';
const INSTALL_M = 'cccc0001-2ad3-45f9-b50b-a15ecc100001';
const INSTALL_AR = 'dddd0001-2ad3-45f9-b50b-a15edd100001';
const ART_MAX = '66666666-6666-4666-8666-666666666661';
const ART_DELIA = '66666666-6666-4666-8666-666666666662';
const PK = 'pk-' + 'k'.repeat(40);

const MIG_DIR = path.join(H.REPO_ROOT, 'supabase', 'platform-migrations');
const STREAM_0011 = [
  '0001_team_platform_foundation.sql', '0002_tenant_integrity_invitations.sql',
  '0003_grants_policies_role_enforcement.sql', '0004_sync_envelope_observations.sql',
  '0005_ingest_receipts_push.sql', '0006_inapp_identity.sql',
  '0007_sync_identity_status_and_closure.sql', '0008_team_invitation_lifecycle.sql',
  '0009_member_revoke_row_count_fix.sql', '0010_editions.sql', '0011_editions_fixes.sql',
];
const STREAM_0012 = [...STREAM_0011, '0012_capture_leases.sql', '0012_capture_leases.sql'];

const STORAGE_STUB = `
CREATE SCHEMA IF NOT EXISTS storage;
CREATE TABLE IF NOT EXISTS storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE IF NOT EXISTS storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, UNIQUE(bucket_id,name));
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO anon, authenticated;
GRANT ALL ON storage.objects TO anon, authenticated;
`;

const USERS = [
  [OWNER, 'owner@example.invalid'], [ADMIN2, 'a2@example.invalid'], [ZOE, 'v@example.invalid'],
  [VIEWER, 'vw@example.invalid'],
  [MANAGER, 'm@example.invalid'], [ARTISTU, 'ar@example.invalid'], [OUTSIDER, 'out@example.invalid'],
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
    return { ok: false, error: String(e.message), detail: e.detail };
  } finally {
    await db.exec('RESET ROLE');
    await db.query('SELECT set_config($1,$2,false)', ['request.jwt.claims', '']);
    await db.query("SELECT set_config('app.install_id','',false)");
  }
}
const one = (r) => { if (!r.ok) throw new Error(r.error); return r.rows[0] && r.rows[0].r; };

// World: OWNER bootstraps; ADMIN2 admin, ZOE and MANAGER managers, VIEWER viewer,
// ARTISTU artist; OUTSIDER is not a member. Every member enrols a keyed device.
async function world() {
  const db = await boot(STREAM_0012);
  const org = one(await as(db, OWNER, 'SELECT public.org_bootstrap($1,$2) AS r', ['Org', null])).org_id;
  const enroll = (user, install, key = PK) => as(db, user,
    'SELECT public.device_enroll($1,$2,$3,NULL,NULL,$4) AS r', [org, install, 'Mac of ' + user.slice(0, 4), key]);
  one(await enroll(OWNER, INSTALL_OWNER));
  const admit = async (userId, email, role, installId) => {
    const inv = one(await as(db, OWNER, 'SELECT public.invitation_issue($1,$2,$3::public.org_role,$4::interval) AS r', [org, email, role, '7 days']));
    one(await as(db, userId, 'SELECT public.invitation_accept($1) AS r', [inv.token]));
    one(await enroll(userId, installId));
  };
  await admit(ADMIN2, 'a2@example.invalid', 'admin', INSTALL_A2);
  await admit(ZOE, 'v@example.invalid', 'manager', INSTALL_V);
  await admit(VIEWER, 'vw@example.invalid', 'viewer', INSTALL_VW);
  await admit(MANAGER, 'm@example.invalid', 'manager', INSTALL_M);
  await admit(ARTISTU, 'ar@example.invalid', 'artist', INSTALL_AR);
  await db.query('INSERT INTO public.artists (id, org_id, display_name) VALUES ($1,$2,$3),($4,$2,$5)',
    [ART_MAX, org, 'Elias', ART_DELIA, 'Delia']);
  await db.query("INSERT INTO public.profiles (user_id, display_name) VALUES ($1,'Alec'),($2,'Zoe'),($3,'Boss')",
    [OWNER, ZOE, MANAGER]);

  const acquire = (user, install, service, artist = ART_MAX, kind = 'capture') => as(db, user,
    'SELECT public.capture_lease_acquire($1,$2,$3,$4,$5) AS r', [org, install, service, artist, kind]);
  const beat = (user, install, leaseId, fence = null) => as(db, user,
    'SELECT public.capture_lease_heartbeat($1,$2,$3,$4) AS r', [org, install, leaseId, fence]);
  const release = (user, install, leaseId, reason = 'released') => as(db, user,
    'SELECT public.capture_lease_release($1,$2,$3,$4) AS r', [org, install, leaseId, reason]);
  const force = (user, service, leaseId) => as(db, user,
    'SELECT public.capture_lease_force_expire($1,$2,$3) AS r', [org, service, leaseId]);
  const status = (user) => as(db, user, 'SELECT * FROM public.capture_leases_status($1)', [org]);
  const row = async (service) => (await db.query(
    'SELECT * FROM public.capture_leases WHERE org_id = $1 AND service = $2', [org, service])).rows[0];
  const log = async () => (await db.query(
    'SELECT * FROM public.capture_lease_log WHERE org_id = $1 ORDER BY id', [org])).rows;
  // Superuser time travel on the lease row: shift every timestamp back.
  const ago = (service, acquiredAgo, beatAgo) => db.query(
    `UPDATE public.capture_leases SET acquired_at = now() - $3::interval,
       hard_expires_at = now() - $3::interval + interval '45 minutes',
       last_beat_at = now() - $4::interval
     WHERE org_id = $1 AND service = $2`, [org, service, acquiredAgo, beatAgo]);
  const deviceId = async (install) => (await db.query('SELECT id FROM public.devices WHERE install_id = $1', [install])).rows[0].id;
  return { db, org, acquire, beat, release, force, status, row, log, ago, deviceId, enroll };
}

test('0012 is pure ASCII and refuses to apply without 0011', async () => {
  const bytes = fs.readFileSync(path.join(MIG_DIR, '0012_capture_leases.sql'));
  const bad = bytes.findIndex((b) => b > 0x7e || (b < 0x20 && b !== 0x0a && b !== 0x0d && b !== 0x09));
  assert.equal(bad, -1, `non-ASCII byte at offset ${bad}`);
  const db = await boot(STREAM_0011.slice(0, 10)); // through 0010 only
  await assert.rejects(db.exec(H.readPlatformMigration('0012_capture_leases.sql')), /0012 precondition failed/);
});

test('pin 1: double acquire of the same service -- exactly one wins, fence moves by exactly 1', async () => {
  const w = await world();
  const a = await w.acquire(ZOE, INSTALL_V, 'spotify');
  assert.ok(a.ok, a.error);
  const b = await w.acquire(MANAGER, INSTALL_M, 'spotify');
  assert.equal(b.ok, false);
  assert.match(b.error, /E_LEASE_HELD/);
  const detail = JSON.parse(b.detail);
  assert.equal(detail.holder_name, 'Zoe');
  assert.equal(detail.artist_name, 'Elias');
  assert.equal(detail.holder_is_me, false);
  const r = await w.row('spotify');
  assert.equal(r.state, 'live');
  assert.equal(Number(r.fence), 1);
  assert.equal(r.lease_id, a.rows[0].r.lease_id);
  assert.equal(Number(a.rows[0].r.fence), 1);
  assert.equal(a.rows[0].r.head_seq, 0);
  // The same device is not re-entrant either.
  const again = await w.acquire(ZOE, INSTALL_V, 'spotify');
  assert.match(again.error, /E_LEASE_HELD/);
  assert.equal(JSON.parse(again.detail).holder_is_me, true);
  assert.equal(Number((await w.row('spotify')).fence), 1);
});

test('pin 2: the lock is per SERVICE, not per artist -- Spotify for Delia is refused, Apple stays free', async () => {
  const w = await world();
  assert.ok((await w.acquire(ZOE, INSTALL_V, 'spotify', ART_MAX)).ok);
  const k = await w.acquire(MANAGER, INSTALL_M, 'spotify', ART_DELIA);
  assert.match(k.error, /E_LEASE_HELD/);
  const apple = await w.acquire(MANAGER, INSTALL_M, 'apple', ART_DELIA);
  assert.ok(apple.ok, apple.error);
  assert.equal(Number(apple.rows[0].r.fence), 1);
});

test('heartbeat extends last_beat_at on the server clock and returns server_now', async () => {
  const w = await world();
  const lease = one(await w.acquire(ZOE, INSTALL_V, 'spotify'));
  await w.ago('spotify', '3 minutes', '3 minutes');
  const before = (await w.row('spotify')).last_beat_at;
  const hb = await w.beat(ZOE, INSTALL_V, lease.lease_id, lease.fence);
  assert.ok(hb.ok, hb.error);
  const after = (await w.row('spotify')).last_beat_at;
  assert.ok(after.getTime() > before.getTime() + 170000, 'beat moved last_beat_at to now');
  assert.ok(hb.rows[0].r.server_now);
  // A beat four minutes later still finds it live (4:59 since this beat would too).
  await w.ago('spotify', '8 minutes', '4 minutes 59 seconds');
  assert.ok((await w.beat(ZOE, INSTALL_V, lease.lease_id)).ok);
  assert.match((await w.acquire(MANAGER, INSTALL_M, 'spotify')).error, /E_LEASE_HELD/);
});

test('pin 3: lazy expiry -- 4:59 since the last beat is held, 5:01 is free with a no_heartbeat log row', async () => {
  const w = await world();
  const lease = one(await w.acquire(ZOE, INSTALL_V, 'spotify'));
  await w.ago('spotify', '10 minutes', '4 minutes 59 seconds');
  assert.match((await w.acquire(MANAGER, INSTALL_M, 'spotify')).error, /E_LEASE_HELD/);
  await w.ago('spotify', '10 minutes', '5 minutes 1 second');
  // Status reads it as free without a write.
  const st = await w.status(ZOE);
  assert.ok(st.ok, st.error);
  assert.equal(st.rows.find((r) => r.service === 'spotify').held, false);
  assert.equal((await w.row('spotify')).state, 'live');
  assert.equal((await w.log()).length, 0);
  // The dead holder cannot beat back to life.
  const hb = await w.beat(ZOE, INSTALL_V, lease.lease_id);
  assert.match(hb.error, /E_LEASE_LOST/);
  assert.match(hb.error, /no_heartbeat/);
  const b = await w.acquire(MANAGER, INSTALL_M, 'spotify');
  assert.ok(b.ok, b.error);
  assert.equal(Number(b.rows[0].r.fence), 2);
  const log = await w.log();
  assert.equal(log.length, 1);
  assert.equal(log[0].end_reason, 'no_heartbeat');
  assert.equal(log[0].lease_id, lease.lease_id);
  assert.equal(log[0].holder_user_id, ZOE);
});

test('pin 3 (cap): heartbeat refused from 40 min; lease stays live to 45 min (commit grace), then hard_cap', async () => {
  const w = await world();
  const lease = one(await w.acquire(ZOE, INSTALL_V, 'spotify'));
  await w.ago('spotify', '39 minutes 59 seconds', '30 seconds');
  assert.ok((await w.beat(ZOE, INSTALL_V, lease.lease_id)).ok);
  await w.ago('spotify', '40 minutes 1 second', '30 seconds');
  const capped = await w.beat(ZOE, INSTALL_V, lease.lease_id);
  assert.match(capped.error, /E_LEASE_CAP/);
  // Commit grace: still live for commits, still blocks others.
  const dev = await w.deviceId(INSTALL_V);
  const chk = await w.db.query('SELECT sync_authz.capture_lease_commit_check($1,$2,$3,$4,$5,$6) AS r',
    [w.org, 'spotify', ART_MAX, lease.lease_id, lease.fence, dev]);
  assert.equal(chk.rows[0].r, null);
  await w.ago('spotify', '44 minutes 59 seconds', '1 minute');
  assert.match((await w.acquire(MANAGER, INSTALL_M, 'spotify')).error, /E_LEASE_HELD/);
  await w.ago('spotify', '45 minutes 1 second', '1 minute');
  const chk2 = await w.db.query('SELECT sync_authz.capture_lease_commit_check($1,$2,$3,$4,$5,$6) AS r',
    [w.org, 'spotify', ART_MAX, lease.lease_id, lease.fence, dev]);
  assert.equal(chk2.rows[0].r, 'E_LEASE_LOST');
  const b = await w.acquire(MANAGER, INSTALL_M, 'spotify');
  assert.ok(b.ok, b.error);
  const log = await w.log();
  assert.equal(log.length, 1);
  assert.equal(log[0].end_reason, 'hard_cap');
});

test('release: only the holder device; idempotent; already-dead is a no-op', async () => {
  const w = await world();
  const lease = one(await w.acquire(ZOE, INSTALL_V, 'spotify'));
  // Another member, and the owner on another device, cannot release it.
  const other = await w.release(MANAGER, INSTALL_M, lease.lease_id);
  assert.match(other.error, /E_LEASE_NOT_HOLDER/);
  const ownerTry = await w.release(OWNER, INSTALL_OWNER, lease.lease_id);
  assert.match(ownerTry.error, /E_LEASE_NOT_HOLDER/);
  const otherBeat = await w.beat(MANAGER, INSTALL_M, lease.lease_id);
  assert.match(otherBeat.error, /E_LEASE_NOT_HOLDER/);
  assert.equal((await w.row('spotify')).state, 'live');
  assert.equal((await w.log()).length, 0);
  // Bad reason (server-only reasons) refused.
  assert.match((await w.release(ZOE, INSTALL_V, lease.lease_id, 'force_expired')).error, /E_LEASE_BAD_ARGUMENT/);
  const rel = await w.release(ZOE, INSTALL_V, lease.lease_id, 'idle');
  assert.ok(rel.ok, rel.error);
  assert.equal(rel.rows[0].r.already, false);
  assert.equal((await w.row('spotify')).state, 'released');
  const again = await w.release(ZOE, INSTALL_V, lease.lease_id);
  assert.equal(again.rows[0].r.already, true);
  assert.equal(again.rows[0].r.end_reason, 'idle');
  // Non-holder still refused after it ended.
  assert.match((await w.release(MANAGER, INSTALL_M, lease.lease_id)).error, /E_LEASE_NOT_HOLDER/);
  const log = await w.log();
  assert.equal(log.length, 1);
  assert.equal(log[0].end_reason, 'idle');
  assert.equal(log[0].ended_by, ZOE);
  // A beat after release is lost.
  assert.match((await w.beat(ZOE, INSTALL_V, lease.lease_id)).error, /E_LEASE_LOST/);
  // Free again: fence 2.
  assert.equal(Number(one(await w.acquire(MANAGER, INSTALL_M, 'spotify')).fence), 2);

  // Dead-but-unclosed: release closes it with the TRUE reason and says already.
  const w2 = await world();
  const l2 = one(await w2.acquire(ZOE, INSTALL_V, 'apple'));
  await w2.ago('apple', '10 minutes', '6 minutes');
  const r2 = await w2.release(ZOE, INSTALL_V, l2.lease_id);
  assert.equal(r2.rows[0].r.already, true);
  assert.equal(r2.rows[0].r.end_reason, 'no_heartbeat');
  assert.equal((await w2.log())[0].end_reason, 'no_heartbeat');
});

test('pin 4/5 (lease part): the fence -- a stale holder\'s heartbeat and commit are refused after a newer acquire', async () => {
  const w = await world();
  const a = one(await w.acquire(ZOE, INSTALL_V, 'spotify'));
  const devV = await w.deviceId(INSTALL_V);
  const devM = await w.deviceId(INSTALL_M);
  await w.db.query('SELECT sync_authz.capture_lease_record_commit($1,$2,$3,$4)', [w.org, 'spotify', a.lease_id, 3]);
  // A sleeps 7 minutes; B acquires (fence 2) and B's lease ends too.
  await w.ago('spotify', '7 minutes', '7 minutes');
  const b = one(await w.acquire(MANAGER, INSTALL_M, 'spotify'));
  assert.equal(Number(b.fence), Number(a.fence) + 1);
  const check = (lease, fence, dev, artist = ART_MAX) => w.db.query(
    'SELECT sync_authz.capture_lease_commit_check($1,$2,$3,$4,$5,$6) AS r',
    [w.org, 'spotify', artist, lease, fence, dev]).then((r) => r.rows[0].r);
  assert.equal(await check(b.lease_id, b.fence, devM), null);
  assert.equal(await check(a.lease_id, a.fence, devV), 'E_LEASE_LOST');
  assert.equal(await check(b.lease_id, a.fence, devM), 'E_LEASE_LOST', 'old fence with the new lease id');
  assert.equal(await check(b.lease_id, b.fence, devV), 'E_LEASE_NOT_HOLDER');
  // Review N1: no artist binding -- the one Spotify lease commits any artist the
  // holder can see (an owner tool spans artists); an unknown artist is refused.
  assert.equal(await check(b.lease_id, b.fence, devM, ART_DELIA), null);
  assert.equal(await check(b.lease_id, b.fence, devM, '77777777-7777-4777-8777-777777777777'), 'E_LEASE_ARTIST_FORBIDDEN');
  assert.match((await w.beat(ZOE, INSTALL_V, a.lease_id)).error, /E_LEASE_LOST/);
  assert.match((await w.beat(MANAGER, INSTALL_M, b.lease_id, a.fence)).error, /E_LEASE_LOST/);
  assert.ok((await w.beat(MANAGER, INSTALL_M, b.lease_id, b.fence)).ok);
  // B releases; A's old lease is still lost (not revived by B's end).
  one(await w.release(MANAGER, INSTALL_M, b.lease_id));
  assert.equal(await check(a.lease_id, a.fence, devV), 'E_LEASE_LOST');
  assert.equal(await check(b.lease_id, b.fence, devM), 'E_LEASE_LOST');
  assert.match((await w.beat(ZOE, INSTALL_V, a.lease_id)).error, /E_LEASE_LOST/);
  const log = await w.log();
  assert.deepEqual(log.map((r) => r.end_reason), ['no_heartbeat', 'released']);
  assert.deepEqual(log[0].committed_seqs.map(Number), [3]);
  // Fence never goes backwards across a full cycle.
  assert.equal(Number(one(await w.acquire(ZOE, INSTALL_V, 'spotify')).fence), 3);
});

test('role matrix + RLS: members in streaming roles acquire; artist role, outsiders, keyless or foreign installs cannot', async () => {
  const w = await world();
  for (const [user, install, service] of [[OWNER, INSTALL_OWNER, 'spotify'], [ADMIN2, INSTALL_A2, 'apple'],
    [MANAGER, INSTALL_M, 'amazon'], [ZOE, INSTALL_V, 'pandora']]) {
    const r = await w.acquire(user, install, service);
    assert.ok(r.ok, `${user} ${service}: ${r.error}`);
  }
  const w2 = await world();
  assert.match((await w2.acquire(ARTISTU, INSTALL_AR, 'spotify')).error, /E_LEASE_NOT_PERMITTED/);
  assert.match((await w2.acquire(OUTSIDER, INSTALL_V, 'spotify')).error, /E_LEASE_NOT_PERMITTED/);
  // Somebody else's install id is not this user's device.
  assert.match((await w2.acquire(MANAGER, INSTALL_V, 'spotify')).error, /E_LEASE_NOT_PERMITTED/);
  // An install with no public key cannot capture.
  one(await w2.enroll(OWNER, INSTALL_OWNER2, null));
  assert.match((await w2.acquire(OWNER, INSTALL_OWNER2, 'spotify')).error, /E_LEASE_NOT_PERMITTED/);
  // Unknown artist, bad service, no session.
  assert.match((await w2.acquire(ZOE, INSTALL_V, 'spotify', '77777777-7777-4777-8777-777777777777')).error, /E_LEASE_ARTIST_UNKNOWN/);
  assert.match((await w2.acquire(ZOE, INSTALL_V, 'groover')).error, /E_LEASE_BAD_ARGUMENT/);
  const noSession = await w2.db.query('SELECT public.capture_lease_acquire($1,$2,$3,$4) AS r', [w2.org, INSTALL_V, 'spotify', ART_MAX])
    .then(() => 'ok', (e) => e.message);
  assert.match(noSession, /E_IDENTITY_NO_SESSION/);
  // Status: every member in the org (including the artist role); outsiders refused.
  assert.ok((await w2.status(ARTISTU)).ok);
  assert.match((await w2.status(OUTSIDER)).error, /E_LEASE_NOT_PERMITTED/);
  // No client access to the tables at all.
  for (const t of ['capture_leases', 'capture_lease_log']) {
    for (const u of [ZOE, OWNER]) {
      assert.match((await as(w2.db, u, `SELECT * FROM public.${t}`)).error, /permission denied/);
    }
    assert.match((await as(w2.db, OWNER, `DELETE FROM public.${t}`)).error, /permission denied/);
  }
  // Internal helpers are not callable by clients.
  assert.match((await as(w2.db, OWNER, 'SELECT sync_authz.capture_lease_close($1,$2,$3,now(),NULL)', [w2.org, 'spotify', 'released'])).error, /permission denied/);
  // The log is append-only even for the superuser path.
  const l = one(await w2.acquire(ZOE, INSTALL_V, 'spotify'));
  one(await w2.release(ZOE, INSTALL_V, l.lease_id));
  await assert.rejects(w2.db.query("UPDATE public.capture_lease_log SET end_reason = 'idle'"), /E_LEASE_LOG_APPEND_ONLY/);
});

test('status: everyone sees the holder and the last run per service; lease_id only to holder and admins', async () => {
  const w = await world();
  const z = one(await w.acquire(ZOE, INSTALL_V, 'spotify', ART_MAX));
  await w.db.query("INSERT INTO public.artist_access (org_id, subject_user_id, artist_id, mode) VALUES ($1,$2,$3,'grant')", [w.org, ARTISTU, ART_MAX]);
  const st = await w.status(ARTISTU);
  assert.ok(st.ok, st.error);
  assert.deepEqual(st.rows.map((r) => r.service), ['spotify', 'apple', 'amazon', 'pandora', 'pitches']);
  const sp = st.rows[0];
  assert.equal(sp.held, true);
  assert.equal(sp.holder_name, 'Zoe');
  assert.equal(sp.artist_name, 'Elias');
  assert.equal(sp.holder_is_me, false);
  assert.equal(sp.lease_id, null, 'a non-admin non-holder never sees the lease id');
  assert.ok(sp.holder_device_label);
  assert.ok(sp.cap_at && sp.hard_expires_at && sp.server_now);
  assert.equal(st.rows[1].held, false);
  assert.equal((await w.status(ZOE)).rows[0].lease_id, z.lease_id);
  assert.equal((await w.status(ZOE)).rows[0].holder_is_me, true);
  assert.equal((await w.status(ADMIN2)).rows[0].lease_id, z.lease_id);
  // Last run by anyone: only runs that committed something.
  await w.db.query('SELECT sync_authz.capture_lease_record_commit($1,$2,$3,$4)', [w.org, 'spotify', z.lease_id, 1]);
  one(await w.release(ZOE, INSTALL_V, z.lease_id));
  const m = one(await w.acquire(MANAGER, INSTALL_M, 'spotify', ART_DELIA));
  one(await w.release(MANAGER, INSTALL_M, m.lease_id)); // committed nothing
  const st2 = (await w.status(MANAGER)).rows[0];
  assert.equal(st2.held, false);
  assert.equal(st2.last_run_name, 'Zoe');
  assert.equal(st2.last_run_artist_name, 'Elias');
  assert.equal(st2.last_run_end_reason, 'released');
  assert.ok(st2.last_run_ended_at);
  assert.equal((await w.status(MANAGER)).rows[1].last_run_name, null);
});

test('status: artist names are hidden for artists the caller cannot see (restricted manager)', async () => {
  const w = await world();
  await w.db.query("INSERT INTO public.artist_access (org_id, subject_user_id, artist_id, mode) VALUES ($1,$2,$3,'restrict')", [w.org, MANAGER, ART_DELIA]);
  const z = one(await w.acquire(ZOE, INSTALL_V, 'spotify', ART_DELIA));
  const a = one(await w.acquire(ADMIN2, INSTALL_A2, 'apple', ART_MAX));
  const st = await w.status(MANAGER);
  assert.ok(st.ok, st.error);
  assert.equal(st.rows[0].held, true);
  assert.equal(st.rows[0].holder_name, 'Zoe', 'the lock stays visible');
  assert.equal(st.rows[0].artist_name, null, 'restricted artist is not named');
  assert.equal(st.rows[1].artist_name, 'Elias');
  // last run on the restricted artist is hidden too
  await w.db.query('SELECT sync_authz.capture_lease_record_commit($1,$2,$3,$4)', [w.org, 'spotify', z.lease_id, 1]);
  one(await w.release(ZOE, INSTALL_V, z.lease_id));
  const st2 = (await w.status(MANAGER)).rows[0];
  assert.equal(st2.last_run_name, 'Zoe');
  assert.equal(st2.last_run_artist_name, null);
  assert.equal((await w.status(OWNER)).rows[0].last_run_artist_name, 'Delia');
});

test('force-expire: owner/admin only; the holder is then refused; fence unchanged until the next acquire', async () => {
  const w = await world();
  const z = one(await w.acquire(ZOE, INSTALL_V, 'spotify'));
  assert.match((await w.force(MANAGER, 'spotify', z.lease_id)).error, /E_LEASE_NOT_ADMIN/);
  assert.match((await w.force(ZOE, 'spotify', z.lease_id)).error, /E_LEASE_NOT_ADMIN/);
  const f = await w.force(ADMIN2, 'spotify', z.lease_id);
  assert.ok(f.ok, f.error);
  assert.equal(f.rows[0].r.already, false);
  assert.equal(Number((await w.row('spotify')).fence), 1);
  assert.match((await w.beat(ZOE, INSTALL_V, z.lease_id)).error, /E_LEASE_LOST/);
  const dev = await w.deviceId(INSTALL_V);
  const chk = await w.db.query('SELECT sync_authz.capture_lease_commit_check($1,$2,$3,$4,$5,$6) AS r',
    [w.org, 'spotify', ART_MAX, z.lease_id, z.fence, dev]);
  assert.equal(chk.rows[0].r, 'E_LEASE_LOST');
  assert.equal((await w.force(OWNER, 'spotify', z.lease_id)).rows[0].r.already, true);
  const log = await w.log();
  assert.equal(log[0].end_reason, 'force_expired');
  assert.equal(log[0].ended_by, ADMIN2);
  assert.equal(Number(one(await w.acquire(MANAGER, INSTALL_M, 'spotify')).fence), 2);
});

test('revocation: a holder downgraded to viewer mid-lease, or a revoked device, loses its leases at once', async () => {
  const w = await world();
  const sp = one(await w.acquire(ZOE, INSTALL_V, 'spotify'));
  one(await w.acquire(ZOE, INSTALL_V, 'apple'));
  const devZ = await w.deviceId(INSTALL_V);
  const inv = one(await as(w.db, OWNER, 'SELECT public.invitation_issue($1,$2,$3::public.org_role,$4::interval) AS r', [w.org, 'v@example.invalid', 'viewer', '7 days']));
  const acc = await as(w.db, ZOE, 'SELECT public.invitation_accept($1) AS r', [inv.token]);
  assert.ok(acc.ok, acc.error);
  assert.deepEqual((await w.log()).map((r) => r.end_reason), ['revoked', 'revoked']);
  // Beat and commit after the downgrade are refused.
  assert.match((await w.beat(ZOE, INSTALL_V, sp.lease_id, sp.fence)).error, /E_LEASE_NOT_PERMITTED/);
  const chk = await w.db.query('SELECT sync_authz.capture_lease_commit_check($1,$2,$3,$4,$5,$6) AS r',
    [w.org, 'spotify', ART_MAX, sp.lease_id, sp.fence, devZ]);
  assert.equal(chk.rows[0].r, 'E_LEASE_LOST');
  assert.match((await w.acquire(ZOE, INSTALL_V, 'amazon')).error, /E_LEASE_NOT_PERMITTED/);
  assert.ok((await w.acquire(MANAGER, INSTALL_M, 'spotify')).ok);

  // Even if the lease row survived (trigger bypassed), the commit check refuses
  // a holder whose role is no longer a writer role.
  const w3 = await world();
  const l3 = one(await w3.acquire(MANAGER, INSTALL_M, 'pandora'));
  const devM3 = await w3.deviceId(INSTALL_M);
  await w3.db.exec('ALTER TABLE public.org_members DISABLE TRIGGER org_members_lease_revocation');
  await w3.db.query("UPDATE public.org_members SET role = 'viewer' WHERE user_id = $1", [MANAGER]);
  await w3.db.exec('ALTER TABLE public.org_members ENABLE TRIGGER org_members_lease_revocation');
  assert.equal((await w3.row('pandora')).state, 'live');
  const chk3 = await w3.db.query('SELECT sync_authz.capture_lease_commit_check($1,$2,$3,$4,$5,$6) AS r',
    [w3.org, 'pandora', ART_MAX, l3.lease_id, l3.fence, devM3]);
  assert.equal(chk3.rows[0].r, 'E_LEASE_NOT_PERMITTED');
  assert.match((await w3.beat(MANAGER, INSTALL_M, l3.lease_id)).error, /E_LEASE_NOT_PERMITTED/);

  const w2 = await world();
  one(await w2.acquire(MANAGER, INSTALL_M, 'amazon'));
  const devM = await w2.deviceId(INSTALL_M);
  const rv = await as(w2.db, OWNER, 'SELECT public.device_revoke($1,$2) AS r', [w2.org, devM]);
  assert.ok(rv.ok, rv.error);
  const log = await w2.log();
  assert.equal(log.length, 1);
  assert.equal(log[0].end_reason, 'revoked');
  assert.equal((await w2.row('amazon')).state, 'expired');
});

test('seed leases need the evidence writer and no existing service head', async () => {
  const w = await world();
  assert.match((await w.acquire(ZOE, INSTALL_V, 'spotify', ART_MAX, 'seed')).error, /E_LEASE_SEED_REFUSED/);
  const s = await w.acquire(OWNER, INSTALL_OWNER, 'spotify', ART_MAX, 'seed');
  assert.ok(s.ok, s.error);
  assert.equal(s.rows[0].r.kind, 'seed');
  one(await w.release(OWNER, INSTALL_OWNER, s.rows[0].r.lease_id));
  await w.db.query(`INSERT INTO public.edition_heads (org_id, partition_key, artist_id, seq, object_path, sha256, size_bytes, signature)
    VALUES ($1, $2, $3, 4, 'x', $4, 10, $5)`, [w.org, `artist:${ART_MAX}:spotify`, ART_MAX, 'a'.repeat(64), 'A'.repeat(86) + '==']);
  assert.match((await w.acquire(OWNER, INSTALL_OWNER, 'spotify', ART_MAX, 'seed')).error, /E_LEASE_SEED_REFUSED/);
  const c = one(await w.acquire(ZOE, INSTALL_V, 'spotify', ART_MAX));
  assert.equal(Number(c.head_seq), 4);
  assert.equal(c.head_sha256, 'a'.repeat(64));
});

test('writer roles only: viewer and artist are refused; status stays readable for them', async () => {
  const w = await world();
  for (const svc of ['spotify', 'apple', 'amazon', 'pandora']) {
    assert.match((await w.acquire(VIEWER, INSTALL_VW, svc)).error, /E_LEASE_NOT_PERMITTED/);
    assert.match((await w.acquire(ARTISTU, INSTALL_AR, svc)).error, /E_LEASE_NOT_PERMITTED/);
  }
  // A viewer granted the artist is still a reader.
  await w.db.query("INSERT INTO public.artist_access (org_id, subject_user_id, artist_id, mode) VALUES ($1,$2,$3,'grant')",
    [w.org, VIEWER, ART_MAX]);
  assert.match((await w.acquire(VIEWER, INSTALL_VW, 'spotify')).error, /E_LEASE_NOT_PERMITTED/);
  // A viewer cannot beat someone else's lease or its own nonexistent one.
  const m = one(await w.acquire(MANAGER, INSTALL_M, 'spotify'));
  assert.match((await w.beat(VIEWER, INSTALL_VW, m.lease_id)).error, /E_LEASE_NOT_PERMITTED/);
  assert.equal((await w.log()).length, 0);
  const st = await w.status(VIEWER);
  assert.ok(st.ok, st.error);
  assert.equal(st.rows[0].held, true);
  assert.equal(st.rows[0].lease_id, null);
});

test('artist visibility: nobody can lock a service for an artist they cannot see', async () => {
  const w = await world();
  // A manager with a restrict row on Delia cannot lock any service for Delia.
  await w.db.query("INSERT INTO public.artist_access (org_id, subject_user_id, artist_id, mode) VALUES ($1,$2,$3,'restrict')",
    [w.org, MANAGER, ART_DELIA]);
  const r = await w.acquire(MANAGER, INSTALL_M, 'spotify', ART_DELIA);
  assert.match(r.error, /E_LEASE_ARTIST_FORBIDDEN/);
  assert.equal(await w.row('spotify'), undefined, 'no row, no fence bump');
  assert.ok((await w.acquire(MANAGER, INSTALL_M, 'spotify', ART_MAX)).ok);
  // Owner/admin see every artist; a restrict row does not narrow them.
  await w.db.query("INSERT INTO public.artist_access (org_id, subject_user_id, artist_id, mode) VALUES ($1,$2,$3,'restrict')",
    [w.org, ADMIN2, ART_DELIA]);
  assert.ok((await w.acquire(ADMIN2, INSTALL_A2, 'apple', ART_DELIA)).ok);
});

test('review N1: a lease locks a SERVICE -- acquire without an artist works, the artist is informational, a seed still names one', async () => {
  const w = await world();
  const a = one(await w.acquire(ZOE, INSTALL_V, 'spotify', null));
  assert.equal(a.artist_id, null);
  assert.ok(a.lease_id);
  // Still exactly one holder per service, whatever artist anyone names.
  assert.match((await w.acquire(MANAGER, INSTALL_M, 'spotify', ART_DELIA)).error, /E_LEASE_HELD/);
  assert.match((await w.acquire(MANAGER, INSTALL_M, 'spotify', null)).error, /E_LEASE_HELD/);
  // A seed lease is for one partition: it must name its artist.
  assert.match((await w.acquire(MANAGER, INSTALL_M, 'apple', null, 'seed')).error, /E_LEASE_BAD_ARGUMENT/);
  // The artist-less lease commits-checks for every artist the holder can see.
  const devV = await w.deviceId(INSTALL_V);
  for (const art of [ART_MAX, ART_DELIA]) {
    const r = await w.db.query('SELECT sync_authz.capture_lease_commit_check($1,$2,$3,$4,$5,$6) AS r',
      [w.org, 'spotify', art, a.lease_id, a.fence, devV]);
    assert.equal(r.rows[0].r, null, art);
  }
});
